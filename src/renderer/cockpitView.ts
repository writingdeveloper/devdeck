import { SessionReadGate } from '../shared/sessionReadGate';
import { CloseTombstones } from '../shared/closeTombstones';
import { conversationKey, sameScope } from '../shared/sessionIdentity';
import { hasLabelVersion, acceptsLabelVersion, normalizeSessionLabel, type SessionLabelVersion } from '../shared/sessionLabel';
import { Terminal } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';
import { SearchAddon } from '@xterm/addon-search';
import { activityOrderStamp, filterSessions, groupByActivity, needsAttentionCount, numberCollidingNames, cockpitListSignature, shouldNotifyAttention, foldProjectActivity, sessionNavigationItem, tileHoldingSession, type CockpitSession } from '../shared/cockpitModel';
import type { ShellSessionAction, ShellSessionGroup, ShellSessionInput } from '../shared/shellNavigation';
import { agentUpdateFailed, agentUpdateReady, computeActivity, stripAnsi, type ActivityState } from '../shared/sessionStatus';
import { friendlyModel, contextPercent, contextSeverity } from '../shared/sessionMeta';
import { formatDuration } from '../shared/usage';
import { decideKeyAction, selectionCellLength } from '../shared/terminalKeys';
import { unwrapCopiedUrl } from '../shared/urlCopy';
import { findUrlLinks, findFilePathLinks, type BufferRow } from '../shared/linkWrap';
import { cockpitNavigationId, cockpitNavigationIdForRuntime, createCockpitTileId, legacyCockpitNavigationId, persistedSessionKey, partitionLaunchRestore, takeLaunchRestoreCandidates, takeUpdateRestoreCandidates, removeAutoRestoreMatches, sanitizePersistedList, resolveRestoreTarget, adoptRestorableMatch, type PersistedSession } from '../shared/cockpitPersist';
import { OPEN_FOLDER_MISSING, toAgentId, type AgentId, type OpenMode, type StaleLevel } from '../shared/types';
import { createProviderLogo, providerName } from './providerLogo';
import { tr, currentLang } from './i18n-runtime';
import { toast, reportSaveError, progressToast, undoToast, collectToasts } from './loadError';
import { closeBreakdown, describeBreakdown } from '../shared/sessionSelection';
import { setActiveUsageProvider } from './usageBar';
import { reportShutdownActivity } from './shutdown';
import { createIcon, type IconName } from './icons';
import { deckFor, machineName, machineState, onMachineConnected, onMachinesChanged, LOCAL_MACHINE_ID, HOST_TOO_OLD } from './machineDeck';
import { agentProbeDue, backgroundPollDue, gitRefreshDue, screenScanDue } from '../shared/idleCadence';
import { parseRemoteId } from '../shared/link/machine';
import { ptyCompatFor } from './ptyCompat';
import { followPtySize, type TerminalDims } from '../shared/terminalSize';
import { basename } from '../shared/paths';
import type { PtySessionInfo as RunningSession } from '../main/ptyHost';
import { currentImageRefs, currentImageSourceKey, imageStripState, imageThumbUrl, initImageStrip, openImageById, openSingleImage, refreshImages, showImagesFor, toggleImageStrip, type ImageSource } from './imageStrip';
import { jumpToPrompt, marksFor, promptRows, revealRow } from './termMarks';
import { isElementDrawn, oncePerTask, skipRenderWhileHidden, tileDrawn, type HiddenRenderGuard } from './hiddenTerminal';
import { attachFiles, pathsAsPrompt, sendInPieces } from './attachments';
import { initTimeline, isTimelineOpen, refreshTimeline, showTimelineFor, toggleTimeline, type TimelineSource } from './timeline';
import { pairTurnsWithRows } from '../shared/timeline';
import { isQuickReplyMenuOpen, quickReplies, setQuickReplies, toggleQuickReplyMenu } from './quickReplyMenu';
import { quickReplySlot } from '../shared/quickReplies';
import { activityFromProgramStatus, parseProgramStatus, type ProgramStatus } from '../shared/programStatus';
import { IDLE_MS } from '../shared/sessionStatus';
import { newDot } from './whatsNew';
import type { BackgroundAgent } from '../shared/backgroundAgents';

/** What cockpit:sessionMeta answers with: the log-derived facts plus the ready-made summary line. */
type SessionMetaView = { model: string | null; activeMs: number; contextTokens: number; contextWindow?: number; summary: string | null };
interface Live {
  /** The machine this tile's terminal actually runs on. */ machineId: string;
  tileId: string; session: CockpitSession; term: Terminal; fit: FitAddon; search: SearchAddon; el: HTMLElement;
  /** The GPU renderer, when the machine could give us one; null means xterm is drawing with DOM nodes. */
  lastDataAt: number; lastInputAt: number; recentOutput: string;
  /**
   * What the agent itself last reported (Claude Code's OSC 7501), and since when — or null for a
   * session that does not report, whose state is read off its screen instead.
   */
  native: { status: ProgramStatus; since: number } | null;
  openedSessionId: string | null; openedAt: number; idCheckAt: number;
  /** When the tile's agent was last probed off the process tree — a quiet tile is not probed again. */
  providerCheckAt: number;
  /** When the terminal was last written to (output, a replayed screen, a repaint) — unlike lastDataAt, never withheld. */
  screenDirtyAt: number;
  /** The screen tail the activity tick last read, and when — reused while nothing is written. */
  screenText: string; screenScanAt: number;
  labelVersion: SessionLabelVersion | null;
  customLabel: string | null; meta: SessionMetaView | null; pinned: boolean; lastSelectedAt: number;
  /**
   * Output held back while this tile is being repainted from the machine's scrollback, or null when
   * it is writing straight through.
   *
   * A tile that binds to an ALREADY-RUNNING terminal starts receiving live bytes the moment it is in
   * `live` — which is before the round trip that fetches the screen to paint under them has come
   * back. Written in arrival order that produces the exact artifact reported: the newest output, and
   * then the whole scrollback dumped ON TOP of it, the overlap appearing twice.
   */
  replayPending: string[] | null;
  /** Its machine cannot be reached right now. Display only — see `detachedAt` for what it means. */
  offline: boolean;
  /**
   * When the link to this tile's machine dropped, or null. Kept until the machine's session list is
   * reconciled after a reconnect: a terminal that survived on the other side is rebound or repainted,
   * and one that did not becomes a "previous" entry — never a dead tile that looks alive.
   */
  detachedAt: number | null;
  /** Last time the person was told their keystrokes are going nowhere. */
  offlineToldAt: number;
  /**
   * The size a SMALLER view has this session's pty pinned to, or null when this view is free to fill
   * its pane. Set when a size smaller than the pane is adopted; cleared when a machine comes or goes,
   * and by Refresh — those are the moments the other view may no longer be there.
   */
  ptyCap: TerminalDims | null;
  /** The agent says a newer version of itself is installed and waiting for a restart. */
  updateReady: boolean;
  /** Its screen says its own background update failed (on Windows: the executable was in use). */
  updateFailed: boolean;
  /** The person asked for that restart while a turn was running; it happens when the turn ends. */
  updateWhenIdle: boolean;
  /** For a session in a parallel workspace (a git worktree): what it has done so far, or null. */
  worktree: { files: number; commits: number; dirty: number; branch: string } | null;
  /** When this terminal last changed size: the repaint that follows is not the agent doing anything. */
  resizedAt: number;
}
/** The renderer's display metadata plus the explicit provider launch intent. */
export interface OpenReq { path: string; name: string; staleLevel: StaleLevel; branch: string | null; dirty: number; tileId?: string; sessionId?: string | null; mode: OpenMode; label?: string | null; pinned?: boolean; agentId: AgentId; /** Which machine the project lives on; absent means this one. */ machineId?: string; /** Bind to a terminal that is ALREADY running under this id instead of starting one. */ adoptId?: string; instanceId?: string; labelRevision?: number; /** Picked up because a machine announced it, not because anybody here asked: build it without taking the screen or the keyboard. */ background?: boolean; /** Open one of Claude Code's own background sessions by its short id (`claude attach`). */ attachId?: string; }

const live = new Map<string, Live>();
/** Each tile's "do not draw while hidden" guard, by its element (which outlives a rebind of its id). */
/**
 * A hyperlink a program printed with OSC 8 (Claude Code does, for every address it shows): the text on
 * screen is a label and the address travels in the escape, so the link provider below, which reads
 * the text, never sees it. Left to itself xterm asks with window.confirm and then calls window.open,
 * and this app denies window.open for every window: the question appeared and nothing opened. It
 * goes where a typed-out address goes: main, which opens http(s) and nothing else.
 */
const hyperlinkHandler = { activate: (_e: MouseEvent, uri: string): void => { void window.devdeck.cockpit.openLink(uri); } };
const renderGuards = new WeakMap<HTMLElement, HiddenRenderGuard>();
/** Is the pane the tiles are stacked in displayed (the deck is the open view)? Only the selected tile asks. */
const termPaneDrawn = oncePerTask(() => isElementDrawn(termsEl));
/** How long after a size change a terminal's output is taken to be the repaint, not the agent. */
const RESIZE_ECHO_MS = 700;
/** Sessions closed here that their machine may still list for a moment — never adopted back. */
const closedTiles = new CloseTombstones();
/** Restart waits for the old terminal to be gone before resuming its conversation. */
const exitWaiters = new Map<string, Set<() => void>>();
const navigationListeners = new Set<(items: readonly ShellSessionInput[]) => void>();
const sessionSelectionListeners = new Set<(id: string) => void>();
const sessionsLoadedListeners = new Set<(items: readonly ShellSessionInput[]) => void>();
let cockpitNavigationCallback: ((id?: string) => void) | null = null;
let lastNavigationSignature = '';
let restorable: PersistedSession[] = []; // previous sessions persisted across restarts, not yet restored
let restorableLoaded = false; // guard: don't persist (and clobber the on-disk list) until the initial load resolves
/** Saved entries whose conversation is no longer on disk — their row warns BEFORE it is clicked, since
 *  restoring one opens a fresh session under the same name (see resolveRestoreTarget). */
const missingConversations = new Set<string>();
let missingCheckedAt = 0;
const prevKey = (r: PersistedSession): string => persistedSessionKey(r);
let liveLabels = new Map<string, string>(); // live session id -> display label (#N when a project has several sessions)
let lastListSig = ''; // signature of the last-rendered session list — renderList() skips a rebuild when nothing visible changed
let renameDraft: { id: string; value: string; version: SessionLabelVersion | null; pending: boolean; error: string | null } | null = null;
let editingId: string | null = null; // session being inline-renamed (rendered as an <input> in its row, so re-renders keep it)
let selectedId: string | null = null;
// Context window (tokens) for the header's per-session context % — set from settings at boot + on change.
let contextWindow = 1_000_000;
/** Update the context-window basis for the 🧠 context % (called from settings + boot). */
export function setCockpitContextWindow(w: number): void { contextWindow = w === 200_000 ? 200_000 : 1_000_000; renderHeader(); lastListSig = ''; renderList(); }
/**
 * The window to measure a session's context against. Codex records the model's REAL window in its
 * rollout (e.g. 258400), so that beats the global setting; Claude sends 0 and keeps using the setting.
 */
function windowFor(meta: SessionMetaView | null | undefined): number {
  return meta?.contextWindow && meta.contextWindow > 0 ? meta.contextWindow : contextWindow;
}
// The tray-alert setting doubles as the gate for the attention OS notification — set from settings at boot + on change.
let trayAlertMode: 'off' | 'attention' | 'all' = 'attention';
export function setCockpitTrayAlert(mode: 'off' | 'attention' | 'all'): void { trayAlertMode = mode; }
// Per-session summary line ("what is this session working on"). Main decides the TEXT (and returns
// null when the setting is off); the renderer keeps the flag only to lay the row out accordingly.
let summaryEnabled = true;
let aiSummaryEnabled = false;
export function setCockpitSessionSummary(on: boolean): void {
  summaryEnabled = on !== false;
  document.getElementById('ck-list')?.classList.toggle('with-summary', summaryEnabled);
  lastListSig = ''; renderList();
  for (const id of live.keys()) void refreshMeta(id); // main re-decides the summary per the new setting
}
/** The opt-in AI refinement — the renderer needs it only to know whether a result is worth waiting for. */
export function setCockpitAiSummary(on: boolean): void { aiSummaryEnabled = on === true; }
/** The person's quick replies (null = the defaults for the language); set at boot and from settings. */
export function setCockpitQuickReplies(list: string[] | null): void { setQuickReplies(list); }
let searchEl: HTMLInputElement, groupsEl: HTMLElement, headerEl: HTMLElement, termsEl: HTMLElement, emptyEl: HTMLElement, mainEl: HTMLElement;
let mounted = false;
// Session-sidebar collapse (terminal gets the full width) — set from settings at boot + on toggle.
let sidebarCollapsed = false;
/** Re-apply the collapsed state to the DOM (class + localized button labels). Called on toggle,
 * on boot restore, and after a language switch; safe to call before mount (no-ops). */
export function refreshCockpitSidebar(): void {
  const wrap = document.querySelector<HTMLElement>('#view-cockpit .ck-wrap');
  if (!wrap) return;
  wrap.classList.toggle('list-collapsed', sidebarCollapsed);
  const collapse = document.getElementById('ck-collapse');
  const expand = document.getElementById('ck-expand');
  if (collapse) { collapse.title = tr('cockpit.sidebar_hide'); collapse.setAttribute('aria-label', tr('cockpit.sidebar_hide')); collapse.setAttribute('aria-expanded', String(!sidebarCollapsed)); }
  if (expand) { expand.title = tr('cockpit.sidebar_show'); expand.setAttribute('aria-label', tr('cockpit.sidebar_show')); expand.setAttribute('aria-expanded', String(!sidebarCollapsed)); }
  labelFindBar(); // built once at mount, so a language switch has to reach it here
}
/** Restore the persisted sidebar state (called from boot, after mountCockpit). */
export function setCockpitSidebarCollapsed(collapsed: boolean): void { sidebarCollapsed = collapsed === true; refreshCockpitSidebar(); }

export function mountCockpit(): void {
  if (mounted) return; // idempotent — register the bridge listeners exactly once
  mounted = true;
  searchEl = document.getElementById('ck-search') as HTMLInputElement;
  groupsEl = document.getElementById('ck-groups')!;
  headerEl = document.getElementById('ck-header')!;
  termsEl = document.getElementById('ck-terms')!;
  emptyEl = document.getElementById('ck-empty')!;
  mainEl = document.querySelector('#view-cockpit .ck-main')!;
  const strip = document.getElementById('ck-images');
  // The strip opening or closing changes the terminal's height, and its count lives in the header.
  if (strip) initImageStrip(strip, () => { if (!editingId) renderHeader(); scheduleLayout(); }, { popupIn: termsEl, refsChanged: () => { markSelectedTerminal(); void refreshTimeline(); } });
  // Floats over the terminal's right edge, so opening it never resizes the pty.
  initTimeline(termsEl, () => { if (!editingId) renderHeader(); });
  // Not at start-up: restoring sessions comes first, and the list is not urgent.
  setTimeout(() => void refreshBackgroundAgents(), BACKGROUND_FIRST_POLL_MS);
  // Each listing starts a claude process (~340 ms) here and on every connected machine — so 30 s only
  // while someone is looking at a group that has rows; a minute when it is empty, two unfocused.
  setInterval(() => {
    if (document.hidden) return;
    // A background session opened in a tile is still in the listing, so the listing alone tells.
    const hasRows = [...backgroundAgents.values()].some((list) => list.length > 0);
    if (backgroundPollDue({ now: Date.now(), lastPollMs: backgroundPolledAt, windowFocused: document.hasFocus(), hasRows })) void refreshBackgroundAgents();
  }, BACKGROUND_TICK_MS);
  // Mid-turn, new screenshots show up as they are taken rather than at the end of the turn; between
  // turns a slow re-read still catches images written some other way (another process, a resume).
  // Only the selected session is ever read, and an unchanged transcript costs one stat.
  let imageTick = 0;
  setInterval(() => {
    if (document.hidden) return;
    const sel = selectedId ? live.get(selectedId) : null;
    if (!sel || sel.session.agentId !== 'claude') return;
    imageTick = (imageTick + 1) % 6;
    if (sel.session.activity === 'working' || imageTick === 0) {
      void refreshImages();
      // The screen can print an image's row after the transcript listed it; re-pair while it runs.
      markSelectedTerminal();
    }
  }, 5000);
  // The toolbar's Refresh is the button users already press when a terminal looks wrong; make it
  // mean that. The deck reload is wired separately, in projectsView — both listeners fire.
  document.getElementById('refresh')?.addEventListener('click', () => {
    void redrawCockpitTerminals().then((n) => { if (n > 0) toast(tr('cockpit.redrawn', { count: String(n) })); });
  });
  searchEl.addEventListener('input', renderList);
  buildFindBar();
  const newBtn = document.getElementById('ck-new-session') as HTMLButtonElement;
  document.getElementById('ck-new-label')!.textContent = tr('cockpit.new_session');
  newBtn.title = tr('cockpit.new_session');
  newBtn.addEventListener('click', () => void addSessionToCurrentProject());
  // Sidebar collapse/expand: the session list folds away so the terminal gets the full width.
  // The choice persists (store) and the termsEl ResizeObserver below re-fits the terminal.
  const toggleSidebar = (collapsed: boolean): void => {
    setCockpitSidebarCollapsed(collapsed);
    void window.devdeck.setCockpitSidebar(collapsed);
  };
  document.getElementById('ck-collapse')!.addEventListener('click', () => toggleSidebar(true));
  document.getElementById('ck-expand')!.addEventListener('click', () => toggleSidebar(false));
  refreshCockpitSidebar();

  window.devdeck.cockpit.onData(({ id, chunk }) => {
    const l = live.get(id); if (!l) return;
    // Held back only while a repaint is in flight (see Live.replayPending) so the screen underneath
    // cannot land on top of newer output. Activity tracking is not gated: the session IS producing.
    if (l.replayPending) holdForReplay(l, chunk); else l.term.write(chunk);
    l.screenDirtyAt = Date.now(); // the screen changes either way — a repaint too, which is not counted as output below
    // ConPTY answers every size change with a full repaint of the screen. Counted as output, one window
    // resize (or the usage bar appearing) turned every idle session "working" and reshuffled the
    // recency order; and the repainted screen's OLD text could read as a fresh prompt.
    if (Date.now() - l.resizedAt < RESIZE_ECHO_MS) return;
    l.lastDataAt = Date.now();
    l.recentOutput = (l.recentOutput + stripAnsi(chunk)).slice(-4096);
  });
  window.devdeck.cockpit.onExit(({ id, closed }) => {
    for (const done of [...(exitWaiters.get(id) ?? [])]) done();
    const l = live.get(id); if (!l) return;
    if (closed) {
      // Somebody closed it — at the machine running it, or from another deck watching it. That was a
      // decision, not a crash, so this deck follows it rather than keeping a dead tile that gets
      // saved and comes back as a previous session (or, after an update restart, runs again).
      const name = liveLabels.get(id) ?? l.customLabel ?? l.session.name;
      removeTile(l);
      persist();
      toast(l.machineId === LOCAL_MACHINE_ID
        ? tr('cockpit.closed_elsewhere', { name })
        : tr('cockpit.closed_on_machine', { name, machine: machineName(l.machineId) }));
      return;
    }
    l.session.status = 'exited'; l.session.activity = 'exited';
    renderList(); renderHeader(); updateRailBadge();
  });
  // The pty's size, as it actually is — which is not always what this view asked for. Any number of
  // terminals can be attached to one pty (a tile here, and a tile on every machine watching the same
  // session), and each fits to its own window, so the last one to lay out leaves the pty at ITS size
  // and the others go on drawing at a width the pty no longer has. followPtySize settles that: take
  // a size you can show, put back one you can, and the pty ends up at the smallest view.
  window.devdeck.cockpit.onResized(({ id, cols, rows }) => {
    const l = live.get(id);
    if (!l || l.session.status === 'exited') return;
    const next = followPtySize({ cols: l.term.cols, rows: l.term.rows }, { cols, rows }, paneDims);
    if (next.action === 'ignore') return;
    // Remember a size smaller than this pane: it is another view holding the pty down, and the next
    // layout pass here must not undo it. A claim means this view IS the smallest — nothing to hold.
    l.ptyCap = next.action === 'adopt' && paneDims && (next.size.cols < paneDims.cols || next.size.rows < paneDims.rows)
      ? next.size : null;
    l.term.resize(next.size.cols, next.size.rows);
    // The screen underneath was drawn at the size we just left, so it is repainted rather than left
    // to be half-overwritten. `assertSize` only on a claim: an adopt must not answer the pty back.
    void repaintTile(l, next.action === 'claim');
  });
  // What is running on THIS machine, announced whenever it changes. A paired machine can start a
  // terminal here, and without adopting it the person sitting at this one would see an agent working
  // with no tile to look at — and would lose it entirely on the next restart, since only tiles are
  // persisted.
  window.devdeck.cockpit.onSessions((sessions) => { void adoptAnnounced(LOCAL_MACHINE_ID, sessions); });
  void pullMachineSessions(LOCAL_MACHINE_ID);
  // The same announcement from a paired machine. Its terminals appear here as they are started over
  // there, which is the whole point of connecting to a machine that is already working.
  try {
    window.devdeck.link.onSessions(({ machineId, sessions }) => {
      if (machineId) void adoptAnnounced(machineId, sessions);
    });
  } catch { /* no link on this machine */ }
  // And ask outright the moment a machine becomes reachable — the announcement only covers CHANGES
  // after we are listening, so without this a machine that was already busy stays invisible until it
  // happens to start or end something.
  // Two things are owed to a machine that just came up: the sessions this deck has never seen, and a
  // repaint of the ones it already holds — everything they printed while the link was down reached
  // nobody, and re-attaching does not replay it. Resync goes first so it snapshots the tiles that
  // existed BEFORE this connect, leaving the ones adoption is about to create to paint themselves.
  // Reconcile FIRST, then repaint: reconciling is what rebinds a tile whose terminal came back under
  // a new id (a machine that restarted restores its sessions with fresh ids) and retires the ones that
  // did not come back. Repainting before that would ask the machine for screens it no longer has.
  // Closes owed to that machine go first: they were pressed while it was unreachable, and the
  // sessions they name are still running there until they arrive.
  loadOwedCloses();
  onMachineConnected((machineId) => { void deliverPendingCloses(machineId).then(() => pullMachineSessions(machineId)).then(() => resyncMachineTiles(machineId)); });
  // A machine coming or going is exactly when a size another view was holding this pty down to stops
  // being true — drop the caps and let the pane have its terminals back.
  onMachinesChanged(() => {
    for (const l of live.values()) l.ptyCap = null;
    markMachineReachability();
    scheduleLayout();
  });
  // Re-lay-out the terminals whenever their pane changes size — NOT just on window resize. The
  // always-on usage bar appears/disappears after its async load, resizing #shell (and thus .ck-terms)
  // by ~27px while the user sits on the cockpit; without a re-fit the terminal keeps its old row count
  // and its bottom rows get clipped by #view-cockpit's overflow:hidden. Observing the pane directly
  // covers that, window resizes, and header reflow alike.
  new ResizeObserver(() => scheduleLayout()).observe(termsEl);
  setInterval(tickActivity, 1000);
  setInterval(refreshAllMeta, 30_000); // model/active-time change slowly — refresh on a slow tick (+ on open/select)
  sendTrayAlertImage(); // hand the main process a red-dotted tray icon for the attention alert
  renderAll();
  // Load previously-open sessions (from a prior quit/crash) as restorable entries. Guard persist()
  // until this resolves so a session opened during the load window can't clobber the on-disk list;
  // then persist once to capture any such session in the correct union.
  window.devdeck.cockpit.loadSessions()
    .then(async (list) => {
      const { saved, candidates } = takeLaunchRestoreCandidates(sanitizePersistedList(list));
      restorable = saved; restorableLoaded = true; renderList(); publishSessionsLoaded(); if (live.size > 0) persist();
      void refreshMissingConversations(); // mark entries whose conversation is gone before they're clicked
      // Seamless update: if this launch is the relaunch after an update, auto-restore the sessions that
      // were live at restart (consume clears the marker so a later normal launch won't re-trigger).
      const pending = await window.devdeck.consumeAutoRestore().catch(() => [] as PersistedSession[]);
      if (pending.length) await autoRestoreAfterUpdate(pending);
      else await autoRestoreAtLaunch(candidates);
    })
    .catch(() => { restorableLoaded = true; publishSessionsLoaded(); });
}

/** After an update relaunch, re-open the sessions that were live — each resolving to its project's
 *  latest conversation (via restoreSession). They're removed from the "Previous" list first so they
 *  aren't shown as restorable AND opened. Sequential to avoid a simultaneous PTY burst. */
async function autoRestoreAfterUpdate(pending: PersistedSession[]): Promise<void> {
  // Only this machine's tiles (takeUpdateRestoreCandidates says why). A remote tile stays a saved
  // entry and comes back by adoption when its machine announces it — restoring it from here too raced
  // that adoption and started a second conversation on that machine, once per entry, per update.
  const { own, remote } = takeUpdateRestoreCandidates(pending);
  if (remote.length) window.devdeck.logDiagnostic(`update restore: ${own.length} tile(s) of this pc restored here; ${remote.length} remote tile(s) left to adoption`, 'info', 'restore');
  restorable = removeAutoRestoreMatches(restorable, own);
  renderList();
  await restoreInTurn(own);
}

const START_QUIET_MS = 1500;
const START_SILENT_MS = 6000;
const START_SETTLE_MAX_MS = 12_000;

/**
 * Wait for an agent that was just started to finish starting.
 *
 * Restores were already sequential, but "sequential" meant one SPAWN after another: each returns as
 * soon as the process exists, so eight `claude --resume` startups ran at the same time. Measured on a
 * 133MB transcript, one resume peaks at 1.6GB and ~10 CPU-seconds; four at once peaked at 6.6GB and
 * 88 CPU-seconds inside five seconds, and each kept ~1.3GB afterwards. A machine restoring eight —
 * after a reboot, or a paired deck reconnecting and restoring its tiles there — has every core and
 * several GB taken at once, which is the "other PC freezes for two or three minutes" report.
 *
 * Done when output has arrived and then stopped for a moment (the agent drew its screen and waits),
 * or when nothing has arrived at all for a while (an adopted session that is already running and
 * quiet), or at a ceiling — a session that never goes quiet must not stall the rest.
 */
async function settleAfterStart(tileId: string | undefined): Promise<void> {
  if (!tileId) return;
  const started = Date.now();
  while (Date.now() - started < START_SETTLE_MAX_MS) {
    const l = [...live.values()].find((x) => x.tileId === tileId);
    if (!l || l.session.status === 'exited') return;
    const now = Date.now();
    const hasOutput = l.lastDataAt > l.openedAt;
    if (hasOutput && now - l.lastDataAt >= START_QUIET_MS) return;
    if (!hasOutput && now - l.openedAt >= START_SILENT_MS) return;
    await new Promise((r) => setTimeout(r, 250));
  }
}

/** Restore saved entries one at a time, each starting only once the one before has finished starting. */
async function restoreInTurn(entries: PersistedSession[]): Promise<void> {
  for (const entry of entries) {
    await restoreSession(entry);
    await settleAfterStart(entry.tileId);
  }
}

/**
 * Any other launch — after a reboot, a sign-in, a quit — puts back the tiles that were open when the
 * cockpit was last saved, as long as their conversation was used recently (partitionLaunchRestore).
 *
 * This used to bring back nothing: every tile became a saved entry, and the person found an empty
 * cockpit and pressed Restore all — which reopened every saved entry, conversations idle for days
 * included, each a whole agent process. A machine restoring its OWN tiles is also what gives a paired
 * deck its tiles back: it adopts them when this machine announces them.
 */
async function autoRestoreAtLaunch(candidates: PersistedSession[]): Promise<void> {
  if (!candidates.length) return;
  let usedAt: (number | null)[] = [];
  try {
    usedAt = await window.devdeck.cockpit.conversationsLastUsed(candidates.map((e) => ({ projectPath: e.projectPath, sessionId: e.sessionId, agentId: e.agentId })));
  } catch { usedAt = []; } // unanswered → every entry's use is unknown → all stay saved
  // Antigravity keeps no per-conversation transcript; its tile's own last activity is all there is.
  const used = candidates.map((e, i) => usedAt[i] ?? (e.agentId === 'antigravity' ? e.lastActiveMs ?? null : null));
  const { reopen, leave } = partitionLaunchRestore(candidates, used, Date.now());
  window.devdeck.logDiagnostic(`launch restore reopen=${reopen.length} left=${leave.length}`, 'info', 'restore');
  if (leave.length) toast(tr('cockpit.restore_idle_left', { n: String(leave.length) }));
  restorable = removeAutoRestoreMatches(restorable, reopen);
  renderList();
  persist(); // decided — what this left saved must not come back by itself on the next launch
  for (const entry of reopen) {
    // The remembered selection may have reopened this one while the list was being read.
    if (entry.sessionId && [...live.values()].some((l) => l.openedSessionId === entry.sessionId)) continue;
    await restoreSession(entry);
    await settleAfterStart(entry.tileId);
  }
}

// ---- in-terminal find (Ctrl+F over the selected session's scrollback) ----
let findBar: HTMLElement | null = null;
let findInput: HTMLInputElement | null = null;

function buildFindBar(): void {
  findBar = document.createElement('div'); findBar.className = 'ck-find hidden';
  findInput = document.createElement('input');
  findInput.className = 'ck-find-input'; findInput.placeholder = tr('cockpit.find_ph');
  findInput.setAttribute('aria-label', tr('cockpit.find_ph'));
  const prev = document.createElement('button'); prev.className = 'ck-find-btn ck-find-prev'; prev.textContent = '↑';
  const next = document.createElement('button'); next.className = 'ck-find-btn ck-find-next'; next.textContent = '↓';
  const close = document.createElement('button'); close.className = 'ck-find-btn ck-find-close'; close.textContent = '✕';
  const sel = (): Live | undefined => (selectedId ? live.get(selectedId) : undefined);
  findInput.addEventListener('input', () => { const l = sel(); if (l && findInput!.value) l.search.findNext(findInput!.value, { incremental: true }); });
  findInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && e.shiftKey) { e.preventDefault(); const l = sel(); if (l && findInput!.value) l.search.findPrevious(findInput!.value); }
    else if (e.key === 'Enter') { e.preventDefault(); const l = sel(); if (l && findInput!.value) l.search.findNext(findInput!.value); }
    else if (e.key === 'Escape') { e.preventDefault(); closeFindBar(); }
  });
  prev.addEventListener('click', () => { const l = sel(); if (l && findInput!.value) l.search.findPrevious(findInput!.value); });
  next.addEventListener('click', () => { const l = sel(); if (l && findInput!.value) l.search.findNext(findInput!.value); });
  close.addEventListener('click', closeFindBar);
  findBar.append(findInput, prev, next, close);
  labelFindBar();
  termsEl.appendChild(findBar); // .ck-terms is position:relative — the bar floats over the terminal
}

function labelFindBar(): void {
  if (!findBar || !findInput) return;
  findInput.placeholder = tr('cockpit.find_ph'); findInput.setAttribute('aria-label', tr('cockpit.find_ph'));
  for (const [cls, key] of [['ck-find-prev', 'cockpit.find_prev'], ['ck-find-next', 'cockpit.find_next'], ['ck-find-close', 'cockpit.find_close']] as const) {
    const b = findBar.querySelector<HTMLButtonElement>(`.${cls}`);
    if (b) { b.title = tr(key); b.setAttribute('aria-label', tr(key)); }
  }
}

function openFindBar(): void {
  if (!findBar || !findInput) return;
  findBar.classList.remove('hidden');
  findInput.focus(); findInput.select();
}

function closeFindBar(): void {
  if (!findBar) return;
  findBar.classList.add('hidden');
  const l = selectedId ? live.get(selectedId) : undefined;
  l?.search.clearDecorations();
  l?.term.focus(); // hand focus back to the terminal the user was searching
}

/** Persist the current cockpit membership (live sessions + not-yet-restored entries) eagerly,
 *  so a crash/power-outage loses nothing. Dedupe by path: a live path is never also restorable. */
function persist(): void {
  if (!restorableLoaded) return; // initial load not done — persisting now would overwrite the unread list
  const fromLive = liveSessionsForPersist().map((entry) => ({ ...entry, wasLive: true }));
  const liveIds = new Set(fromLive.map(conversationKey).filter((x): x is string => !!x));
  const rest = restorable.filter((r) => !liveIds.has(conversationKey(r) ?? '')); // keep siblings + null-id (antigravity) entries
  void window.devdeck.cockpit.persistSessions([...fromLive, ...rest]).catch(reportSaveError);
}

// Re-checking costs one pass over the flat Codex rollout store, so it is user-paced, not on a tick.
const MISSING_RECHECK_MS = 60_000;

/**
 * Re-check which saved entries' conversations still exist. ONE batched IPC for the whole list — asking
 * per entry would re-index the flat Codex store once per project. Failures leave the rows as they are:
 * an unanswered check must never be read as "gone".
 */
async function refreshMissingConversations(): Promise<void> {
  missingCheckedAt = Date.now();
  const list = restorable.filter((r) => r.sessionId);
  if (!list.length) { missingConversations.clear(); return; }
  // One batched call PER MACHINE. Asking a single machine about every entry would report another
  // machine's conversations as missing — which the row renders as "this session's history is gone".
  const byMachine = new Map<string, PersistedSession[]>();
  for (const entry of list) {
    const machineId = entry.machineId ?? LOCAL_MACHINE_ID;
    const bucket = byMachine.get(machineId);
    if (bucket) bucket.push(entry); else byMachine.set(machineId, [entry]);
  }
  const gone = new Set<string>();
  let anyAnswered = false;
  await Promise.all([...byMachine].map(async ([machineId, entries]) => {
    // An unreachable machine cannot say anything about its conversations, and silence must never be
    // read as "gone" — those rows are simply left as they are.
    if (machineId !== LOCAL_MACHINE_ID && machineState(machineId) !== 'connected') return;
    let exists: boolean[];
    try {
      exists = await deckFor(machineId).cockpit.sessionsExist(entries.map((r) => ({ projectPath: r.projectPath, sessionId: r.sessionId, agentId: r.agentId })));
    } catch { return; }
    anyAnswered = true;
    entries.forEach((r, i) => { if (exists[i] === false) gone.add(prevKey(r)); });
  }));
  if (!anyAnswered) return;
  missingConversations.clear();
  for (const key of gone) missingConversations.add(key);
  renderList();
}

/** The currently-live sessions in PersistedSession form (for saving / update auto-restore). */
export function liveSessionsForPersist(): PersistedSession[] {
  return [...live.values()].map((l) => ({ tileId: l.tileId, runtimeId: l.labelVersion?.instanceId, projectPath: l.session.projectPath, name: l.session.name, sessionId: l.openedSessionId, agentId: l.session.agentId, label: l.customLabel, pinned: l.pinned, lastActiveMs: liveActivityAt(l), machineId: l.machineId === LOCAL_MACHINE_ID ? undefined : l.machineId }));
}
/** How many cockpit sessions are live right now (for the update-restart button label). */
export function liveSessionCount(): number { return [...live.values()].filter((l) => l.session.status !== 'exited').length; }

/**
 * The sessions an update restart should bring back: the RUNNING ones. A tile whose terminal already
 * ended stays a saved entry like any other; re-running it on relaunch revived sessions somebody had
 * closed — or that had crashed — on the strength of a tile nobody had cleared yet.
 */
export function runningSessionsForAutoRestore(): PersistedSession[] {
  const running = new Set([...live.values()].filter((l) => l.session.status !== 'exited').map((l) => l.tileId));
  return liveSessionsForPersist().filter((entry) => running.has(entry.tileId));
}

function navigationIdentity(liveSession: Live): { tileId: string; projectPath: string; sessionId: string | null; runtimeId: string } {
  return { tileId: liveSession.tileId, projectPath: liveSession.session.projectPath, sessionId: liveSession.openedSessionId, runtimeId: liveSession.session.id };
}

function navigationIdForLive(liveSession: Live): string {
  return cockpitNavigationId(navigationIdentity(liveSession));
}

/** "Last time anything happened here" — agent output, the user typing, or the user opening the tile. */
function liveActivityAt(liveSession: Live): number {
  return Math.max(liveSession.openedAt, liveSession.lastDataAt, liveSession.lastInputAt, liveSession.lastSelectedAt);
}

export function cockpitNavigationItems(): ShellSessionInput[] {
  const liveItems = [...live.values()];
  const liveConversationIds = new Set(liveSessionsForPersist().map(conversationKey));
  const previousItems = restorable.filter((item) => !item.sessionId || !liveConversationIds.has(conversationKey(item)));
  const union = [
    ...liveItems.map((item) => item.customLabel || item.session.name),
    ...previousItems.map((item) => item.label || item.name),
  ];
  const labels = numberCollidingNames(union);
  const current = liveItems.map((item, index) => {
    const session = item.session;
    // The same facts the old cockpit row carried: branch (+ uncommitted count), provider, model, and
    // context %. Dropping the model made two sessions of the same repo indistinguishable at a glance.
    const detailBits = [`${session.branch ?? '—'}${session.dirty > 0 ? ` ✎${session.dirty}` : ''}`, providerName(session.agentId)];
    // Which machine this terminal is actually on — shown ONLY when it is not this one, so a
    // single-machine sidebar reads exactly as it did before. Without it two sessions of the same
    // repository on two machines are indistinguishable, and typing into the wrong one is silent.
    const remote = item.machineId !== LOCAL_MACHINE_ID ? { id: item.machineId, label: machineName(item.machineId) } : null;
    const model = friendlyModel(item.meta?.model ?? null);
    if (model) detailBits.push(model);
    const context = contextPercent(item.meta?.contextTokens ?? 0, windowFor(item.meta));
    if (context != null) detailBits.push(`${context}%`);
    return sessionNavigationItem(
      { ...session, id: navigationIdForLive(item) }, labels[index], detailBits.join(' · '), item.pinned,
      summaryEnabled ? item.meta?.summary ?? null : null,
      activityOrderStamp(liveActivityAt(item)),
      remote,
    );
  });
  const previous = previousItems.map((entry, index): ShellSessionInput => ({
    id: cockpitNavigationId(entry),
    projectPath: entry.projectPath,
    label: labels[liveItems.length + index],
    detail: [
      providerName(toAgentId(entry.agentId) ?? 'claude'),
      // A saved entry for another machine says so, and says when it can come back. Without this a
      // row for a machine that is off read exactly like a local one — and clicking it did nothing
      // visible but a toast.
      ...(entry.machineId ? [machineName(entry.machineId)] : []),
      missingConversations.has(prevKey(entry)) ? tr('cockpit.prev_gone')
        : entry.machineId && machineState(entry.machineId) !== 'connected' ? tr('cockpit.prev_machine_offline')
          : tr('cockpit.restore'),
    ].join(' · '),
    activity: 'idle',
    pinned: entry.pinned === true,
    lastActiveMs: entry.lastActiveMs ?? null,
    previous: true,
    conversationGone: missingConversations.has(prevKey(entry)),
  }));
  // Claude Code's own background sessions, except one already open in a tile here.
  const openConversations = new Set(liveItems.map((l) => l.openedSessionId).filter(Boolean));
  const background: ShellSessionInput[] = [];
  for (const [machineId, list] of backgroundAgents) {
    for (const b of list) {
      if (openConversations.has(b.sessionId)) continue;
      background.push({
        id: backgroundNavigationId(machineId, b.id),
        projectPath: b.cwd,
        label: b.name ?? basename(b.cwd),
        detail: [basename(b.cwd), tr(`cockpit.bg_state_${b.state}`), ...(machineId !== LOCAL_MACHINE_ID ? [machineName(machineId)] : [])].join(' · '),
        activity: b.state === 'blocked' ? 'attention' : b.state === 'running' || b.state === 'working' ? 'working' : b.state === 'idle' ? 'turn' : 'idle',
        pinned: false,
        lastActiveMs: b.startedAt,
        backgroundAgent: true,
      });
    }
  }
  return [...current, ...background, ...previous];
}

// ---- Claude Code's own background sessions ----
/** Per machine, the background sessions its `claude agents` lists (see main/backgroundAgents). */
const backgroundAgents = new Map<string, BackgroundAgent[]>();
/** The poll's own tick; whether a listing is due on it is `backgroundPollDue`'s call. */
const BACKGROUND_TICK_MS = 30_000;
let backgroundPolledAt = 0;
const BACKGROUND_FIRST_POLL_MS = 15_000;

function backgroundNavigationId(machineId: string, id: string): string { return `bg:${machineId}:${id}`; }

/** Re-read every reachable machine's background sessions; the sidebar updates if anything changed. */
async function refreshBackgroundAgents(): Promise<void> {
  // "Update all" stops every claude before replacing it; a listing would start one again.
  if (claudeUpdateRunning) return;
  backgroundPolledAt = Date.now();
  const machines = [LOCAL_MACHINE_ID, ...[...live.values()].map((l) => l.machineId).filter((m) => m !== LOCAL_MACHINE_ID && machineState(m) === 'connected')];
  let changed = false;
  for (const machineId of new Set(machines)) {
    const list = await deckFor(machineId).cockpit.backgroundAgents().catch(() => [] as BackgroundAgent[]);
    if (JSON.stringify(list) !== JSON.stringify(backgroundAgents.get(machineId) ?? [])) { backgroundAgents.set(machineId, list); changed = true; }
  }
  if (changed) publishCockpitNavigation();
}

/** Open a background session in a tile, attached to it — the conversation and the session go on as they were. */
function openBackgroundAgent(id: string): boolean {
  const m = /^bg:(.+):([0-9a-f]+)$/i.exec(id);
  if (!m) return false;
  const b = backgroundAgents.get(m[1])?.find((x) => x.id === m[2]);
  if (!b) return false;
  void createSession({ path: b.cwd, name: b.name ?? basename(b.cwd), staleLevel: 'neutral', branch: null, dirty: 0, mode: 'auto', sessionId: b.sessionId, attachId: b.id, agentId: 'claude', machineId: m[1] });
  return true;
}

/**
 * Close background sessions (sidebar ids `bg:<machine>:<id>`): the machine runs `claude stop` then
 * `claude rm`, so the session leaves Claude Code's list; its conversation stays on disk. Until now a
 * background row offered nothing, so a session that finished months ago sat under "Background" for
 * good. `ask` is false when a bulk action already confirmed the whole set.
 */
async function closeBackgroundAgents(ids: readonly string[], ask: boolean): Promise<void> {
  const targets: Array<{ machineId: string; agent: BackgroundAgent }> = [];
  for (const id of ids) {
    const m = /^bg:(.+):([0-9a-f]+)$/i.exec(id);
    const agent = m ? backgroundAgents.get(m[1])?.find((x) => x.id === m[2]) : undefined;
    if (m && agent && !targets.some((t) => t.machineId === m[1] && t.agent.id === agent.id)) targets.push({ machineId: m[1], agent });
  }
  if (!targets.length) return;
  const nameOf = (a: BackgroundAgent): string => a.name ?? basename(a.cwd);
  if (ask && !(await confirmDialog(tr('cockpit.bg_close_confirm', { name: nameOf(targets[0].agent) }), tr('cockpit.close')))) return;
  const many = targets.length > 1;
  // Several at once: one progress line while they go, one summary after — not a toast per session.
  // Each `claude stop` + `claude rm` is a process or two (and up to ten seconds more the first time
  // the background service has to be started), so a dozen sessions take a while, and the rows leave
  // the list one by one as they are confirmed gone.
  const progress = many ? progressToast() : null;
  let done = 0;
  progress?.set(tr('cockpit.bg_closing', { done: '0', total: String(targets.length) }));
  const closed: BackgroundAgent[] = [];
  const failed: Array<{ machineId: string; agent: BackgroundAgent; error: string }> = [];
  // Machines side by side; within a machine one after another, so that the first refusal starts
  // its background service once and the rest find it running.
  const byMachine = new Map<string, BackgroundAgent[]>();
  for (const { machineId, agent } of targets) byMachine.set(machineId, [...(byMachine.get(machineId) ?? []), agent]);
  await Promise.all([...byMachine].map(async ([machineId, agents]) => {
    for (const agent of agents) {
      const result = await deckFor(machineId).cockpit.backgroundClose(agent.id)
        .catch((err): { ok: false; error: 'failed'; detail: string } => ({ ok: false, error: 'failed', detail: String(err) }));
      window.devdeck.logDiagnostic(`close background ${agent.id} on ${machineId === LOCAL_MACHINE_ID ? 'this pc' : machineName(machineId)}: ${result.ok ? 'removed' : result.error}`, result.ok ? 'info' : 'warn', 'sidebar');
      if (result.ok) {
        // Gone from the list it came from; drop the row now rather than at the next poll.
        backgroundAgents.set(machineId, (backgroundAgents.get(machineId) ?? []).filter((x) => x.id !== agent.id));
        closed.push(agent);
      } else failed.push({ machineId, agent, error: result.error });
      done += 1;
      progress?.set(tr('cockpit.bg_closing', { done: String(done), total: String(targets.length) }));
      publishCockpitNavigation();
    }
  }));
  progress?.close();
  if (!many) {
    const { machineId, agent } = targets[0];
    const failure = failed[0];
    if (!failure) toast(tr('cockpit.bg_closed', { name: nameOf(agent) }));
    else if (failure.error === 'host-too-old') toast(tr('cockpit.bg_close_old_host', { machine: machineName(machineId) }));
    else if (machineId === LOCAL_MACHINE_ID) toast(tr('cockpit.bg_close_failed', { name: nameOf(agent), id: agent.id }));
    // The command has to run on the PC that has the session — the one named here, not this one.
    else toast(tr('cockpit.bg_close_failed_on_machine', { name: nameOf(agent), id: agent.id, machine: machineName(machineId) }));
  } else {
    if (closed.length) toast(tr('cockpit.bg_closed_many', { n: String(closed.length) }));
    for (const machineId of new Set(failed.filter((f) => f.error === 'host-too-old').map((f) => f.machineId))) {
      toast(tr('cockpit.bg_close_old_host', { machine: machineName(machineId) }));
    }
    const refused = failed.filter((f) => f.error !== 'host-too-old');
    if (refused.length) toast(tr('cockpit.bg_close_failed_many', { n: String(refused.length), names: refused.map((f) => nameOf(f.agent)).join(', ') }));
  }
  publishCockpitNavigation();
}

/**
 * Among these sidebar rows, the live tiles attached to one of Claude's background sessions (on the
 * tile's own machine), with the session each is attached to. Closing such a tile ends only the
 * `claude attach`: the session runs on, and its row comes straight back under "Background" to be
 * closed a second time — so a close of the tile offers to end the session too.
 */
function attachedBackground(ids: readonly string[]): Array<{ machineId: string; agent: BackgroundAgent }> {
  const out: Array<{ machineId: string; agent: BackgroundAgent }> = [];
  for (const id of ids) {
    if (id.startsWith('bg:')) continue;
    const l = [...live.values()].find((entry) => navigationIdForLive(entry) === id);
    if (!l?.openedSessionId || l.session.agentId !== 'claude') continue;
    const agent = backgroundAgents.get(l.machineId)?.find((b) => b.sessionId === l.openedSessionId);
    if (agent && !out.some((o) => o.machineId === l.machineId && o.agent.id === agent.id)) out.push({ machineId: l.machineId, agent });
  }
  return out;
}

/** One-release migration map for shell contexts saved before opaque tile identities existed. */
export function cockpitNavigationAliases(): ReadonlyMap<string, string> {
  const aliases = new Map<string, string>();
  const ambiguous = new Set<string>();
  const add = (entry: { tileId?: string; projectPath: string; sessionId: string | null; runtimeId?: string }): void => {
    const legacy = legacyCockpitNavigationId(entry);
    const current = cockpitNavigationId(entry);
    if (aliases.has(legacy) && aliases.get(legacy) !== current) { aliases.delete(legacy); ambiguous.add(legacy); }
    else if (!ambiguous.has(legacy)) aliases.set(legacy, current);
  };
  for (const item of live.values()) add(navigationIdentity(item));
  for (const item of restorable) add(item);
  return aliases;
}

export function onCockpitNavigationChange(listener: (items: readonly ShellSessionInput[]) => void): () => void {
  navigationListeners.add(listener);
  listener(cockpitNavigationItems());
  return () => navigationListeners.delete(listener);
}

export function onCockpitSessionsLoaded(listener: (items: readonly ShellSessionInput[]) => void): () => void {
  sessionsLoadedListeners.add(listener);
  if (restorableLoaded) listener(cockpitNavigationItems());
  return () => sessionsLoadedListeners.delete(listener);
}

export function onCockpitSessionSelected(listener: (id: string) => void): () => void {
  sessionSelectionListeners.add(listener);
  return () => sessionSelectionListeners.delete(listener);
}

export function setCockpitNavigationCallback(callback: (id?: string) => void): void {
  cockpitNavigationCallback = callback;
}

function publishSessionsLoaded(): void {
  const items = cockpitNavigationItems();
  for (const listener of sessionsLoadedListeners) listener(items);
}

function publishCockpitNavigation(): void {
  const items = cockpitNavigationItems();
  const signature = JSON.stringify(items);
  if (signature === lastNavigationSignature) return;
  lastNavigationSignature = signature;
  for (const listener of navigationListeners) listener(items);
}

export function activateCockpitSession(id: string): void {
  const current = [...live.values()].find((entry) => navigationIdForLive(entry) === id || legacyCockpitNavigationId(navigationIdentity(entry)) === id);
  if (current) { select(current.session.id); return; }
  const previous = restorable.find((entry) => cockpitNavigationId(entry) === id || legacyCockpitNavigationId(entry) === id);
  if (previous) { void restoreSession(previous); return; }
  openBackgroundAgent(id);
}

/**
 * Per-project live status for the deck's summary + card stripes (no IPC — renderer-shared).
 *
 * For ONE machine's projects. Two machines usually carry the same folder layout, so keyed by path
 * alone a session working on this PC lit up the same-named project on the paired one's deck — badge,
 * summary count and activity order included.
 */
export function liveProjectActivity(machineId: string = LOCAL_MACHINE_ID): Map<string, 'attention' | 'working'> {
  return foldProjectActivity([...live.values()].filter((l) => l.machineId === machineId).map((l) => ({ projectPath: l.session.projectPath, activity: l.session.activity })));
}

/** Advisory provider presence for open-control copy; click-time routing still rechecks real history. */
export function liveProjectProviders(projectPath: string, machineId: string = LOCAL_MACHINE_ID): AgentId[] {
  return [...new Set([...live.values()]
    .filter((l) => l.machineId === machineId && l.session.projectPath === projectPath && l.session.status !== 'exited')
    .map((l) => l.session.agentId))];
}

/** Re-fit the active terminal when the cockpit becomes visible (xterm can't size while hidden). */
export function showCockpit(): void {
  if (selectedId) { scheduleLayout(); requestAnimationFrame(() => live.get(selectedId!)?.term.focus()); }
  // Transcripts disappear WHILE the app runs (Claude Code prunes them on its own startup), so re-check
  // when the user comes back to this view — throttled, since each check re-indexes the Codex store.
  if (restorableLoaded && Date.now() - missingCheckedAt > MISSING_RECHECK_MS) void refreshMissingConversations();
}

/**
 * Which live tile this open request would land on top of, if any.
 *
 * A deck/board "open" carries no session id, so the main process resolves it to the project's NEWEST
 * conversation — exactly the one a tile is most likely to already hold. Without this, opening a project
 * you are already working in spawned a SECOND agent on the same session log: two tiles, two names, one
 * transcript shown twice, and two processes appending to one file.
 *
 * `mode: new` ("+ New session") is an explicit fork and never dedupes. If the ids can't be read — including
 * when the caller sent no provider and the globally selected one owns a different store — this answers
 * null and the open proceeds as before: a missed dedupe, never a wrong one.
 */
async function duplicateTileFor(p: OpenReq): Promise<string | null> {
  if (p.mode === 'new') return null;
  // The same path on two machines is two projects: only a tile on the machine being opened counts.
  const machineId = p.machineId ?? LOCAL_MACHINE_ID;
  const tiles = [...live.entries()]
    .filter(([, l]) => l.machineId === machineId && l.session.projectPath === p.path && l.session.agentId === p.agentId)
    .map(([id, l]) => ({ id, sessionId: l.openedSessionId, agentId: l.session.agentId, exited: l.session.status === 'exited' }));
  if (!tiles.length) return null; // nothing of this project is open — no lookup needed at all
  let target = p.sessionId ?? null;
  if (!target) {
    try {
      const ids = await deckFor(machineId).cockpit.sessionIds(p.path, p.agentId);
      target = ids[0] ?? null; // newest-first — what the main process's continue path resolves to
    } catch { return null; }
  }
  return tileHoldingSession(tiles, target, p.agentId);
}

/** Called by Projects "open": switch to the cockpit FIRST (so terminals fit a visible pane), then create a session per project. */
export async function openProjectsInCockpit(projects: OpenReq[]): Promise<void> {
  cockpitNavigationCallback?.();
  for (const p of projects) {
    const dup = await duplicateTileFor(p);
    if (dup) {
      // Already open: go to it. Named, because the tile the user renamed no longer says the folder name.
      select(dup);
      toast(tr('cockpit.already_open', { name: liveLabels.get(dup) || live.get(dup)?.session.name || p.name }));
      continue;
    }
    await createSession(p);
  }
}

/** Open a session for the request; false = refused or failed (already cleaned up + reported via toast). */
/**
 * Send a clipboard image to the machine running this session, then inject the path it landed at.
 *
 * Every failure is reported. A silently-not-pasted screenshot is the worst outcome here: the person
 * carries on describing an image the agent was never given, and only finds out several turns later.
 */
/** The ordinary paste: whatever text is on the clipboard, straight into the terminal. */
function pasteClipboardText(term: Terminal): void {
  void window.devdeck.clipboard.readText().then((t) => { if (t) term.paste(t); });
}

/** Give files to a session: by their own path locally, as uploaded copies on another machine. */
async function attachToTerminal(files: File[], machineId: string, term: Terminal): Promise<void> {
  // A file that takes more than a moment to send says how far it has got, so a large one does not
  // look like nothing happened.
  let progress = null as ReturnType<typeof progressToast> | null;
  const out = await attachFiles(files, {
    local: machineId === LOCAL_MACHINE_ID,
    receiveImage: (b64) => deckFor(machineId).cockpit.receiveImage(b64),
    receiveFile: (name, b64) => deckFor(machineId).cockpit.receiveFile(name, b64),
    upload: (file, onProgress) => sendInPieces(file, deckFor(machineId).cockpit, onProgress),
    pathForFile: (f) => window.devdeck.cockpit.pathForFile(f),
    onProgress: (file, sent) => {
      if (file.size < 8 * 1024 * 1024) return;
      progress ??= progressToast();
      progress.set(tr('cockpit.attach_sending', { name: file.name, percent: String(Math.floor((sent / file.size) * 100)), size: formatBytes(file.size) }));
    },
  });
  progress?.close();
  if (out.paths.length) { term.paste(pathsAsPrompt(out.paths)); term.focus(); }
  // Every file that did not make it is said out loud: an attachment that silently went missing is
  // one the person goes on talking about while the agent never saw it.
  const notes: string[] = [];
  if (out.paths.length) notes.push(tr('cockpit.attached', { count: String(out.paths.length) }));
  if (out.skippedNonImage) notes.push(tr('cockpit.attach_kinds_only', { count: String(out.skippedNonImage), machine: machineName(machineId) }));
  if (out.hostTooOld) notes.push(tr('cockpit.attach_host_too_old', { count: String(out.hostTooOld), machine: machineName(machineId) }));
  if (out.tooLarge) notes.push(tr('cockpit.attach_too_large', { count: String(out.tooLarge) }));
  if (out.noSpace) notes.push(tr('cockpit.attach_no_space', { count: String(out.noSpace), machine: machineName(machineId) }));
  if (out.failed) notes.push(tr('cockpit.attach_failed', { count: String(out.failed) }));
  if (notes.length) toast(notes.join(' · '));
}

function formatBytes(n: number): string {
  if (n >= 1024 ** 3) return `${(n / 1024 ** 3).toFixed(1)} GB`;
  return `${Math.max(1, Math.round(n / 1024 ** 2))} MB`;
}

/** 📎: the same as a drop, through the system file picker. */
function pickAttachments(machineId: string, term: Terminal): void {
  const input = document.createElement('input'); input.type = 'file'; input.multiple = true;
  input.addEventListener('change', () => { const files = Array.from(input.files ?? []); if (files.length) void attachToTerminal(files, machineId, term); });
  input.click();
}

/** Where the image strip reads a session's images from: the machine running it. */
function imageSourceFor(l: { session: CockpitSession; machineId: string; openedSessionId: string | null; term?: Terminal }): ImageSource | null {
  const sid = l.openedSessionId;
  if (!sid || l.session.agentId !== 'claude') return null;
  const deck = deckFor(l.machineId);
  const projectPath = l.session.projectPath;
  const term = l.term;
  return {
    key: `${l.machineId}|${projectPath}|${sid}`,
    list: () => deck.cockpit.sessionImages(projectPath, sid, 'claude'),
    get: (id, size) => deck.cockpit.sessionImage(projectPath, sid, id, size),
    openFile: l.machineId === LOCAL_MACHINE_ID ? (path) => { void window.devdeck.cockpit.openFile(projectPath, path); } : undefined,
    canReveal: term ? (id) => marksFor(term).locate(id) !== null : undefined,
    reveal: term ? (id) => { marksFor(term).reveal(id); term.focus(); } : undefined,
    attach: term ? (png) => attachPicture(l.machineId, term, png) : undefined,
  };
}

/**
 * A picture from the viewer — marked up or as it was — handed to the session the way a pasted
 * screenshot is: written where the session runs, its path typed into the prompt.
 */
async function attachPicture(machineId: string, term: Terminal, png: string): Promise<boolean> {
  let path: string | null = null;
  try { path = await deckFor(machineId).cockpit.receiveImage(png); } catch { path = null; }
  if (!path) return false;
  term.paste(path + ' ');
  term.focus();
  return true;
}

/** Where the timeline reads a session's turns from, and how it finds them in the terminal. */
function timelineSourceFor(l: Live): TimelineSource | null {
  const sid = l.openedSessionId;
  if (!sid || l.session.agentId !== 'claude') return null;
  const deck = deckFor(l.machineId);
  const projectPath = l.session.projectPath;
  const term = l.term;
  const key = `${l.machineId}|${projectPath}|${sid}`;
  return {
    key,
    turns: () => deck.cockpit.sessionTurns(projectPath, sid, 'claude'),
    // Shared with the image strip, which reads the same session's list.
    images: () => (currentImageSourceKey() === key ? currentImageRefs() : []),
    locate: (turns) => pairTurnsWithRows(turns, promptRows(term)),
    reveal: (row) => { revealRow(term, row); term.focus(); },
    openImage: (id) => { openImageById(id); },
  };
}

/** Type a quick reply into a session and send it, as if the person had typed it and pressed Enter. */
function sendQuickReply(id: string, text: string): void {
  const l = live.get(id);
  if (!l || l.session.status === 'exited') return;
  l.term.paste(text);
  // Enter on its own, after the paste: inside the paste it would be text, not a submit.
  setTimeout(() => l.term.input(String.fromCharCode(13)), 30);
  l.term.focus();
}

/** Pair the selected session's images with the rows of its terminal they were printed on. */
function markSelectedTerminal(): void {
  const l = selectedId ? live.get(selectedId) : null;
  if (!l) return;
  // The strip follows the selection, but its list may still be the previous session's for a moment.
  const src = imageSourceFor(l);
  marksFor(l.term).update(src && currentImageSourceKey() === src.key ? currentImageRefs() : []);
}

const MARK_SETTLE_MS = 2500;
let markTimer: ReturnType<typeof setTimeout> | null = null;
function scheduleMarkSelected(): void {
  if (markTimer || currentImageRefs().length === 0) return;
  markTimer = setTimeout(() => { markTimer = null; markSelectedTerminal(); }, MARK_SETTLE_MS);
}

/** Hover preview for an image row in the terminal: a thumbnail beside the pointer. */
let hoverPreview: HTMLElement | null = null;
let hoverSeq = 0;
function showHoverPreview(id: string, e: MouseEvent): void {
  hideHoverPreview();
  const seq = ++hoverSeq;
  const el = document.createElement('div'); el.className = 'ck-img-hover';
  const img = document.createElement('img'); img.alt = '';
  el.appendChild(img);
  el.style.left = `${Math.min(e.clientX + 14, window.innerWidth - 260)}px`;
  // Above the pointer when there is room, below it near the top — never over the row being hovered.
  el.style.top = `${e.clientY > 200 ? e.clientY - 180 : e.clientY + 18}px`;
  void imageThumbUrl(id).then((url) => {
    if (seq !== hoverSeq || !url) return;
    img.src = url;
    document.body.appendChild(el);
    hoverPreview = el;
  });
}
function hideHoverPreview(): void { hoverSeq++; hoverPreview?.remove(); hoverPreview = null; }

async function pasteImageToRemote(machineId: string, term: Terminal): Promise<void> {
  let payload: { tooLarge: boolean; bytes: string | null } | null = null;
  try { payload = await window.devdeck.clipboard.readImageBytes(); } catch { payload = null; }
  // No image on the clipboard: this was an ordinary text paste that happened to land in a remote
  // session. `null` is how the main process says "nothing to read", so it is the same answer the
  // local path uses to fall through — not a failure worth a toast, and certainly not a reason to
  // swallow the text the user meant to paste.
  if (!payload) { pasteClipboardText(term); return; }
  if (payload.tooLarge || !payload.bytes) { toast(tr('cockpit.remote_image_too_large')); return; }
  let remotePath: string | null = null;
  try { remotePath = await window.devdeck.machine(machineId).cockpit.receiveImage(payload.bytes); } catch { remotePath = null; }
  if (!remotePath) { toast(tr('cockpit.remote_image_failed')); return; }
  term.paste(remotePath + ' ');
  toast(tr('cockpit.image_pasted'));
}

/**
 * Build a tile — spawning its terminal, or binding to one that is already running.
 *
 * Serialized per machine against that machine's session announcements (see `onMachineQueue`), because
 * opening a session and being told what is running are two views of the SAME event and must not
 * interleave.
 */
async function createSession(p: OpenReq): Promise<boolean> {
  // Adoption already runs on the machine's queue — it IS the announcement handler — so re-entering
  // the queue here would deadlock waiting for the run that is calling us.
  if (p.adoptId) return buildTile(p);
  return onMachineQueue(p.machineId ?? LOCAL_MACHINE_ID, () => buildTile(p));
}

/**
 * Every tile draws with xterm's DOM renderer, which repaints a changed row as a whole.
 *
 * Tiles used to draw with the WebGL addon, which repaints changed CELLS. On the machines that
 * reported it, Claude Code's screen built up stale cells under that renderer: old status lines
 * stacked down the screen, and earlier text showing through exactly where new text had spaces. The
 * terminal's own buffer was right all along — minimizing and restoring the window, which makes xterm
 * redraw every row and changes nothing else (no resize reaches the pty), cleared it every time. A
 * renderer that can leave a screen wrong is not a trade worth making: measured when it was added, it
 * left the GPU process's cost where it was (14.2% -> 14.5%) and took about a fifth off the renderer's.
 */
async function buildTile(p: OpenReq): Promise<boolean> {
  // Before any DOM: xterm has to be told, at construction, whether its pty is a Windows one, and
  // that is a fact about the machine the session runs on (see ptyCompatFor).
  const windowsPty = await ptyCompatFor(p.machineId ?? LOCAL_MACHINE_ID);
  const el = document.createElement('div'); el.className = 'ck-term'; termsEl.appendChild(el);
  el.dataset.ptyBackend = windowsPty?.backend ?? 'none'; // what this tile believes its pty is — the one thing that decides the resize rule
  // Make this terminal visible BEFORE fitting: FitAddon measures 0 on a display:none element,
  // which would spawn the PTY at the wrong size. select() below re-affirms the show/hide state.
  // Hidden by DOM query rather than by walking `live`: a terminal that lost its place in the map is
  // exactly the one that must not be left showing, and the map can no longer reach it.
  hideAllTerminals();
  el.classList.add('show');
  // No cursor blink: it is a repaint twice a second per visible terminal for the life of the app,
  // and the spinner beside the input already says whether the agent is busy.
  const term = new Terminal({ fontFamily: 'Cascadia Mono, Consolas, monospace', fontSize: 12, theme: { background: '#0a0b0e' }, cursorBlink: false, scrollback: 10_000, windowsPty, allowProposedApi: true, linkHandler: hyperlinkHandler }); // markers and decorations (termMarks) are "proposed" API
  const fit = new FitAddon(); term.loadAddon(fit); term.open(el); fit.fit();
  el.dataset.termRenderer = 'dom'; // read by the perf/link harnesses and by anyone debugging a slow machine
  // Every tile but the selected one is display:none, and xterm goes on drawing those — a full screen
  // per scrolled line, at its very slowest (see hiddenTerminal.ts). The perf gate reads the stamp.
  const guard = skipRenderWhileHidden(term, () => tileDrawn(el, termPaneDrawn));
  renderGuards.set(el, guard);
  el.dataset.termHiddenSkip = guard.installed ? 'on' : 'off';
  // The size this terminal is actually drawing at. Written on every resize because a pty is shared:
  // when two machines watch one session, "do both terminals agree with the pty" is the whole
  // question, and it cannot be read back off the screen — a row of text is as long as its content.
  const stampSize = (): void => { el.dataset.termSize = `${term.cols}x${term.rows}`; };
  stampSize();
  // Found by element, not by id: a resize can land before this tile is registered, and after a rebind
  // its id is a different one.
  term.onResize(() => { stampSize(); for (const l of live.values()) if (l.el === el) { l.resizedAt = Date.now(); break; } });
  // Make http(s) links clickable → open via a scheme-guarded IPC. Custom provider instead of the
  // WebLinksAddon: Claude's renderer HARD-wraps long URLs at its own inner width (real newlines +
  // indentation), which the addon can't join — clicking then opened only the first fragment. Our
  // provider (shared findUrlLinks) joins soft-wrapped rows by ground truth and hard-wrapped rows via
  // the same conservative fragment heuristic as unwrapCopiedUrl.
  const LINK_CONTEXT_ROWS = 6;
  /** Ceiling on how far the soft-wrap walk above may run, so a pathological line cannot make a hover
   *  scan the whole scrollback. 2000 characters at 40 columns still fits inside it. */
  const LINK_SCAN_LIMIT_ROWS = 64;
  const linkProvider = {
    provideLinks(bufferLineNumber: number, callback: (links: { range: { start: { x: number; y: number }; end: { x: number; y: number } }; text: string; activate: (e: MouseEvent, text: string) => void }[] | undefined) => void) {
      const buf = term.buffer.active;
      const hoveredIdx = bufferLineNumber - 1; // 0-based buffer row
      // The window has to REACH the row the URL starts on. A URL can be thousands of characters and
      // occupy dozens of rows, and a fixed ±6 meant that hovering anywhere past the sixth row handed
      // the finder a window that begins mid-URL — so it either found nothing or built a link out of
      // the tail. `isWrapped` says a row continues the one above it, which is ground truth, so the
      // window follows the logical line to both of its ends and only then adds the fixed context that
      // covers a TUI's own hard wraps. Bounded, because this runs on every hover.
      // A row continues a URL either because xterm wrapped it (isWrapped — ground truth) or because
      // the TUI printed its own newline mid-URL, which leaves a bare run of URL characters. Both are
      // walked; findUrlLinks re-validates every join, so a row that merely looks like one costs
      // nothing but a slightly wider scan.
      const continuesUrl = (i: number): boolean => {
        const line = buf.getLine(i);
        if (!line) return false;
        if (line.isWrapped) return true;
        const t = line.translateToString(true).trim();
        return t.length > 0 && !/\s/.test(t) && !/^https?:\/\//i.test(t);
      };
      let first = hoveredIdx;
      for (let i = 0; i < LINK_SCAN_LIMIT_ROWS && first > 0 && continuesUrl(first); i++) first--;
      first = Math.max(0, first - LINK_CONTEXT_ROWS);
      let last = hoveredIdx;
      for (let i = 0; i < LINK_SCAN_LIMIT_ROWS && last + 1 < buf.length && continuesUrl(last + 1); i++) last++;
      last = Math.min(buf.length - 1, last + LINK_CONTEXT_ROWS);
      const rows: BufferRow[] = [];
      for (let i = first; i <= last; i++) {
        const line = buf.getLine(i);
        rows.push({ text: line?.translateToString(true) ?? '', wrapped: !!line?.isWrapped });
      }
      const rel = hoveredIdx - first;
      // xterm ranges are 1-based with an inclusive end cell; our cols are 0-based/exclusive-end.
      const toRange = (h: { start: { row: number; col: number }; end: { row: number; col: number } }) =>
        ({ start: { x: h.start.col + 1, y: first + h.start.row + 1 }, end: { x: h.end.col, y: first + h.end.row + 1 } });
      const onRow = (h: { start: { row: number }; end: { row: number } }) => h.start.row <= rel && rel <= h.end.row;
      const links = [
        ...findUrlLinks(rows).filter(onRow).map((h) => ({
          range: toRange(h), text: h.url,
          activate: (_e: MouseEvent, text: string) => { void window.devdeck.cockpit.openLink(text); },
        })),
        // An image row: the thumbnail on hover, the image on click. Which image it is was worked out
        // when the rows were marked (termMarks); a row nothing was paired with links to nothing.
        ...imageRowLinks(rows[rel]?.text ?? '', hoveredIdx),
        // Local file paths the agent printed (e.g. "> [image] assets\a.png", "› [file] SFX\bell.wav")
        // — click opens the OS default app (inert-content extensions only, re-checked in main).
        ...findFilePathLinks(rows).filter(onRow).map((h) => ({
          range: toRange(h), text: h.url,
          activate: (_e: MouseEvent, text: string) => {
            // A remote session's paths belong to the OTHER machine. Opening them here would either
            // fail the allowlist or — far worse — open a same-named file that exists locally and is
            // entirely unrelated work. Refuse and say why rather than open the wrong thing.
            // An IMAGE, though, can travel: its pixels are read over there and shown here.
            if (machineId !== LOCAL_MACHINE_ID) {
              if (/\.(?:png|jpe?g|gif|webp|bmp)$/i.test(text)) { openSingleImage(() => deckFor(machineId).cockpit.imageFile(p.path, text, 'full'), text); return; }
              toast(tr('cockpit.remote_file_unavailable', { machine: machineName(machineId) })); return;
            }
            void window.devdeck.cockpit.openFile(p.path, text);
          },
        })),
      ];
      callback(links.length ? links : undefined);
    },
  };
  /** Links for the `[Image]` placeholders on one row, when they were paired with a known image. */
  function imageRowLinks(text: string, row: number): { range: { start: { x: number; y: number }; end: { x: number; y: number } }; text: string; activate: (e: MouseEvent, text: string) => void; hover: (e: MouseEvent) => void; leave: () => void }[] {
    if (!text.includes('[Image')) return [];
    const out: ReturnType<typeof imageRowLinks> = [];
    for (const m of text.matchAll(/\[Image(?: #\d{1,4})?\]/g)) {
      const col = m.index ?? 0;
      const id = marksFor(term).idAt(row, col);
      if (!id) continue;
      out.push({
        range: { start: { x: col + 1, y: row + 1 }, end: { x: col + m[0].length, y: row + 1 } }, text: m[0],
        activate: () => { hideHoverPreview(); openImageById(id); },
        hover: (e) => showHoverPreview(id, e),
        leave: () => hideHoverPreview(),
      });
    }
    return out;
  }
  term.registerLinkProvider(linkProvider);
  // Claude Code's own status report. xterm draws nothing for it; the handler only records it.
  term.parser.registerOscHandler(7501, (payload) => {
    const status = parseProgramStatus(payload);
    if (status) noteProgramStatus(term, status);
    return true;
  });
  // Files dropped on the terminal are handed to the agent by path, as 📎 does (see attachments.ts).
  // preventDefault on dragover is what makes this a drop target at all — without it Electron would
  // navigate the window to the dropped file.
  el.addEventListener('dragover', (e) => {
    if (!e.dataTransfer?.types.includes('Files')) return;
    e.preventDefault(); e.dataTransfer.dropEffect = 'copy'; el.classList.add('drop-target');
  });
  el.addEventListener('dragleave', (e) => { if (!el.contains(e.relatedTarget as Node | null)) el.classList.remove('drop-target'); });
  el.addEventListener('drop', (e) => {
    e.preventDefault(); el.classList.remove('drop-target');
    const files = Array.from(e.dataTransfer?.files ?? []);
    if (files.length) void attachToTerminal(files, machineId, term);
  });
  // Resolve the Ctrl+C copy-vs-SIGINT conflict (and Ctrl+V paste) before xterm forwards the key.
  // Returning false stops xterm processing it, so 'copy'/'paste' never reach the PTY as keystrokes.
  term.attachCustomKeyEventHandler((e) => {
    const action = decideKeyAction(e, term.hasSelection());
    if (action === 'copy') { window.devdeck.clipboard.writeText(unwrapCopiedUrl(term.getSelection())); return false; }
    if (action === 'paste') {
      e.preventDefault(); // cancel the native paste gesture so xterm's own paste can't double with our IPC paste
      // Prefer a clipboard IMAGE (screenshot): main writes it to a temp PNG and returns the path, which
      // we inject as text — Claude Code reads an image off a path even where native clipboard-image paste
      // can't (e.g. Windows). No image on the clipboard → fall back to the normal text paste.
      // A session on another machine is decided FIRST. Reading the image here writes a temp PNG on
      // this machine, and for a remote session that file is then thrown away unread — the bytes have
      // to travel and the host writes its own copy. Asking the remote path directly costs one fewer
      // encode-and-write per pasted screenshot and leaves no orphan behind.
      if (machineId !== LOCAL_MACHINE_ID) { void pasteImageToRemote(machineId, term); return false; }
      window.devdeck.clipboard.readImage().then((imgPath) => {
        if (imgPath) { term.paste(imgPath + ' '); toast(tr('cockpit.image_pasted')); return; }
        pasteClipboardText(term);
      });
      return false;
    }
    if (action === 'find') { e.preventDefault(); openFindBar(); return false; } // Ctrl+F searches scrollback, never reaches the PTY
    // A slot with no phrase is left to the terminal, as the chord was before quick replies existed.
    const slot = quickReplySlot(e);
    const phrase = slot === null ? undefined : quickReplies()[slot];
    if (phrase) {
      e.preventDefault();
      // By terminal, not by the session declared below: a key can arrive while the tile is still opening.
      const owner = [...live.values()].find((x) => x.term === term);
      if (owner) sendQuickReply(owner.session.id, phrase);
      return false;
    }
    if (action === 'prompt-prev' || action === 'prompt-next') {
      e.preventDefault();
      if (!jumpToPrompt(term, action === 'prompt-prev' ? -1 : 1)) toast(tr('cockpit.prompt_none'));
      return false;
    }
    // Swallowed here so the PTY never sees it; the shell's own document listener does the focusing
    // (the DOM event still bubbles — returning false only stops xterm from forwarding it).
    if (action === 'quickopen') { e.preventDefault(); return false; }
    return true;
  });
  const search = new SearchAddon(); term.loadAddon(search);
  // Image rows are re-paired once the screen settles after new output — only for the selected
  // tile, and only when it has images at all, so a streaming session costs one scan every few seconds.
  term.onWriteParsed(() => { if (selectedId && live.get(selectedId)?.term === term) scheduleMarkSelected(); });
  // Copy-on-select: selecting text copies it right away (like Claude Code's own auto-copy / classic
  // Windows quick-edit). This matters most while a TUI has mouse tracking ON — a plain drag goes to the
  // TUI, so the user selects with Shift+drag, and requiring another Ctrl+C afterwards was exactly the
  // step that intermittently turned into a SIGINT. Debounced so mid-drag updates don't spam the
  // clipboard; skipped for the programmatic re-select in layoutTerminals (guard below) so a background fit
  // can't clobber whatever the user copied elsewhere in the meantime.
  // Triggered by the mouse GESTURE itself (mouseup after a drag / double-click word select), never by
  // xterm's selection events: those also fire for programmatic select() (layoutTerminals' restore) and
  // around buffer reflow/repaint, and copying such a selection would silently overwrite whatever the
  // user last copied in another app. mouseup is deterministic: exactly what the user just highlighted.
  el.addEventListener('mouseup', () => {
    setTimeout(() => { // let xterm finalize the selection for this gesture first
      if (!term.hasSelection()) return;
      const s = term.getSelection();
      if (s.trim()) window.devdeck.clipboard.writeText(unwrapCopiedUrl(s));
    }, 50);
  });
  const { cols, rows } = term;
  const machineId = p.machineId ?? LOCAL_MACHINE_ID;
  // Main answers a failed open with id:'' (allowlist refusal / pty spawn error) — but guard the invoke
  // itself too, so a reject can't leak the terminal we already mounted or abort a restore-all loop.
  let res: { id: string; agentId: AgentId; sessionId: string | null; error?: string; adopted?: boolean; label?: string | null; labelRevision?: number; instanceId?: string };
  if (p.adoptId) {
    // Binding to a terminal that is already running — started by the person at that machine, or by
    // this one before a restart. Nothing is spawned; the tile simply takes ownership of the stream.
    res = { id: p.adoptId, agentId: p.agentId, sessionId: p.sessionId ?? null, label: p.label ?? null, instanceId: p.instanceId, labelRevision: p.labelRevision };
  } else {
    try {
      // The machine that owns the project opens it. A remote answer carries an id already qualified
      // with that machine, which is what lets input/resize/close below stay machine-agnostic.
      res = await deckFor(machineId).cockpit.open({ projectPath: p.path, sessionId: p.sessionId ?? null, cols, rows, mode: p.mode, agentId: p.agentId, ...(p.attachId ? { attachId: p.attachId } : {}) });
    } catch (err) {
      res = { id: '', agentId: 'claude', sessionId: null, error: err instanceof Error ? err.message : String(err) };
    }
  }
  // The machine answered with a session it was ALREADY running for this conversation rather than a
  // new one. If this deck holds that tile, this open was a duplicate: switch to it. Otherwise bind to
  // the running terminal exactly as adoption does — repaint from its screen, then stream.
  if (res.adopted && res.id && live.has(res.id)) {
    el.remove(); term.dispose(); select(res.id);
    toast(tr('cockpit.already_open', { name: liveLabels.get(res.id) ?? p.name }));
    return true;
  }
  const adopting = !!p.adoptId || res.adopted === true;
  if (!res.id) {
    // Refused or failed: tear the terminal down, restore the prior selection, and SAY SO. A silent
    // vanish read as "the click did nothing", whether the cause was a path outside the allowlist, a
    // deleted folder, or a machine that would not answer.
    el.remove(); term.dispose(); if (selectedId) select(selectedId);
    const why = res.error === OPEN_FOLDER_MISSING ? tr('cockpit.open_folder_missing', { path: p.path }) : res.error;
    toast(why ? `${tr('cockpit.open_failed', { name: p.name })} — ${why}` : tr('cockpit.open_failed', { name: p.name }));
    return false;
  }
  const session: CockpitSession = { id: res.id, projectPath: p.path, name: p.name, agentId: res.agentId, status: 'running', staleLevel: p.staleLevel, branch: p.branch, dirty: p.dirty, activity: 'working' };
  term.onData((d) => {
    // Through `session.id`, not the id captured at open: a tile rebound to a terminal that came back
    // under a new id after its machine restarted must type into THAT one.
    const current = session.id;
    const l = live.get(current);
    if (l?.offline) {
      // Say so, rather than dropping the keystroke in a send that has nowhere to go.
      if (Date.now() - l.offlineToldAt > 5_000) { l.offlineToldAt = Date.now(); toast(tr('cockpit.machine_offline_input', { machine: machineName(l.machineId) })); }
      return;
    }
    window.devdeck.cockpit.input(current, d);
    if (l) { l.recentOutput = ''; l.lastInputAt = Date.now(); } // typing answers any pending prompt → "your turn", not "working"
  });
  // Consume the matching restorable entry (dedupe by session id, not path — siblings stay), inheriting
  // its pin + label when the open request has none (deck/board opens don't know about pins).
  const adopted = adoptRestorableMatch(restorable, res.sessionId ?? null, { tileId: p.tileId, label: adopting ? res.label ?? null : p.label ?? null, pinned: !!p.pinned, authoritativeLabel: adopting, scope: { machineId, projectPath: p.path, agentId: res.agentId } });
  restorable = adopted.rest;
  // Whatever else reached this id loses its terminal here rather than being left stacked over this
  // one. A tile evicted from `live` can never be hidden again (hiding needs the map to find it) and
  // .ck-term is absolutely positioned, so the evicted one would sit on top, blank, forever.
  const displaced = live.get(res.id);
  if (displaced && displaced.el !== el) { displaced.el.remove(); displaced.term.dispose(); }
  live.set(res.id, {
    machineId, tileId: adopted.tileId ?? createCockpitTileId(), session, term, fit, search, el,
    lastDataAt: Date.now(), lastInputAt: 0, recentOutput: '', native: null,
    openedSessionId: res.sessionId ?? null, openedAt: Date.now(), idCheckAt: Date.now(),
    providerCheckAt: 0, screenDirtyAt: Date.now(), screenText: '', screenScanAt: 0,
    labelVersion: hasLabelVersion(res) ? { instanceId: res.instanceId, labelRevision: res.labelRevision } : null,
    customLabel: adopting ? adopted.label : null, meta: null, pinned: adopted.pinned, lastSelectedAt: Date.now(),
    offline: false, detachedAt: null, offlineToldAt: 0,
    // A terminal we are BINDING to is already producing, and its screen has yet to be fetched. Hold
    // its output until the screen is under it (replayInto releases). A terminal we started has no
    // history to paint, so it writes through from the first byte.
    replayPending: adopting ? [] : null,
    ptyCap: null,
    updateReady: false, updateFailed: false, updateWhenIdle: false, resizedAt: 0, worktree: null,
  });
  // Repaint what is already on that terminal. Without this, attaching to work in progress shows a
  // blank rectangle until the agent next speaks — which, while it is thinking, can be minutes, and
  // reads as a dead session rather than a busy one.
  //
  // Started on the very next statement after the tile is registered, and paired with the hold armed
  // there: nothing between the two can throw and leave a terminal holding its output forever. It is a
  // round trip, so the sooner it is asked for, the less has to be held.
  if (adopting) void replayInto(res.id, machineId, term);
  // Tell the owning machine what this tile is called, so a deck on the OTHER side of a link shows the
  // session's name rather than re-deriving the repository folder.
  if (!adopting && adopted.label && hasLabelVersion(res)) {
    try {
      const result = await window.devdeck.cockpit.renameSession(res.id, adopted.label, res);
      if ('snapshot' in result) syncAdoptedLabel(machineId, res.id, result.snapshot.label, result.snapshot);
    } catch (error) { reportSaveError(error); }
  } // Attaching to an existing terminal is a READ, never a cached-title write-back.
  // A session another machine started arrives in the sidebar, NOT under the person's hands: taking
  // the screen and the keyboard sent whatever they were typing into somebody else's agent — possibly
  // into its "allow this?" prompt. It was made visible above only so it could be measured.
  const current = selectedId && selectedId !== res.id ? live.get(selectedId) : undefined;
  if (p.background && current) {
    el.classList.remove('show');
    current.el.classList.add('show');
    renderGuards.get(current.el)?.redrawIfSkipped(); // it was behind the new tile while that one was measured
    renderList();
  } else select(res.id);
  updateRailBadge();
  persist();
  // Attaching does not itself tell the host our size; a resize does, and it is also what starts the
  // stream flowing for a session this viewer did not open.
  if (adopting) window.devdeck.cockpit.resize(res.id, term.cols, term.rows);
  void refreshMeta(res.id);
  void refreshGit(res.id);
  return true;
}

/**
 * One queue per machine, shared by OPENING a session there and by handling what that machine says it
 * is running.
 *
 * These two must never interleave, and that is not a subtlety — it is the whole correctness of both.
 * A machine publishes its new pty to every listener BEFORE the open call it came from has answered,
 * so the announcement lands while the tile being opened is not yet in `live`. Handled concurrently,
 * the announcement reads that session as one nobody is showing and builds a SECOND tile for the very
 * terminal that is opening: two terminals for one pty, only one of which receives its output.
 *
 * Queuing makes the ordering the code always assumed — the tile is registered, then the announcement
 * is reconciled against it and finds nothing to adopt.
 */
const machineQueues = new Map<string, Promise<unknown>>();
function onMachineQueue<T>(machineId: string, task: () => Promise<T>): Promise<T> {
  const previous = machineQueues.get(machineId) ?? Promise.resolve();
  const next = previous.catch(() => { /* a failed run must not wedge the queue */ }).then(task);
  // The queue follows the SETTLED task, so one rejection can't strand every later open behind it.
  machineQueues.set(machineId, next.catch(() => undefined));
  return next;
}

/**
 * Handle an announcement of what is running on a machine: adopt the unknown, retire the vanished.
 *
 * Serialized per machine. Two announcements arriving close together (a session opens while another
 * exits) would otherwise both see the same "unknown" id and each create a tile for it.
 */
const sessionReads = new SessionReadGate();
function adoptAnnounced(machineId: string, sessions: readonly RunningSession[], token = sessionReads.begin(machineId)): Promise<void> {
  return onMachineQueue(machineId, async () => {
    if (!sessionReads.current(machineId, token)) return;
    const adopted = await syncMachineSessions(machineId, sessions, () => sessionReads.current(machineId, token));
    if (!sessionReads.current(machineId, token)) return;
    closedTiles.observe(machineId, sessions.map((info) => info.id));
    noteSessionsGone(machineId, sessions.map((info) => info.id));
    if (adopted > 0 && machineId !== LOCAL_MACHINE_ID) {
      toast(tr('cockpit.adopted_remote', { n: adopted, machine: machineName(machineId) }));
    }
  });
}

/**
 * Reflect each machine's reachability on its tiles.
 *
 * A remote tile used to stay "running" after its machine went away: the screen froze, and every
 * keystroke went into a send that quietly dropped it. The tile now says the machine is offline, and
 * remembers that it went through a disconnect, so the reconnect can tell "still there" from "gone".
 */
function markMachineReachability(): void {
  let changed = false;
  for (const l of live.values()) {
    if (l.machineId === LOCAL_MACHINE_ID) continue;
    const offline = machineState(l.machineId) !== 'connected';
    if (offline === l.offline) continue;
    l.offline = offline;
    if (offline) sessionReads.begin(l.machineId);
    // An exited tile goes through the disconnect too: its final screen is worth keeping while the
    // machine is away, but once the machine is back that terminal is gone for good, and the tile is
    // reconciled like any other — rebound if the conversation returned, retired if not.
    if (offline) { l.detachedAt = l.detachedAt ?? Date.now(); if (l.session.status !== 'exited') l.session.activity = 'offline'; }
    else if (l.session.activity === 'offline') l.session.activity = 'idle';
    changed = true;
    window.devdeck.logDiagnostic(`reachability ${machineName(l.machineId)} ${offline ? 'offline' : 'back'} tile=${l.session.id.slice(-12)} status=${l.session.status}`, 'info', 'link');
  }
  if (changed) { renderAll(); updateRailBadge(); }
}

/**
 * A terminal that came back under a new id after its machine restarted: keep the TILE — its label,
 * pin, place in the list and scrollback — and point it at the new terminal.
 */
function rebindTile(l: Live, newId: string): void {
  const oldId = l.session.id;
  if (oldId !== newId && l.machineId !== LOCAL_MACHINE_ID) window.devdeck.cockpit.detach(oldId);
  live.delete(oldId);
  l.session.id = newId;
  l.labelVersion = null;
  l.session.status = 'running';
  l.session.activity = 'idle';
  l.offline = false;
  l.detachedAt = null;
  live.set(newId, l);
  if (selectedId === oldId) selectedId = newId;
  l.replayPending = [];
  void replayInto(newId, l.machineId, l.term);
  window.devdeck.cockpit.resize(newId, l.term.cols, l.term.rows);
}

/** A tile whose terminal did not survive its machine's absence becomes a saved entry — one click restores it there. */
function retireToPrevious(l: Live): void {
  const entry: PersistedSession = {
    tileId: l.tileId, projectPath: l.session.projectPath, name: l.session.name, sessionId: l.openedSessionId,
    agentId: l.session.agentId, label: l.customLabel, pinned: l.pinned || undefined, lastActiveMs: liveActivityAt(l),
    machineId: l.machineId === LOCAL_MACHINE_ID ? undefined : l.machineId,
  };
  if (l.machineId !== LOCAL_MACHINE_ID) window.devdeck.cockpit.detach(l.session.id);
  restorable = [entry, ...restorable.filter((r) => r.tileId !== entry.tileId)];
  removeTile(l);
}

/** Ask a machine what it is running, then reconcile. Used when a link comes up. */
export async function pullMachineSessions(machineId: string): Promise<void> {
  const token = sessionReads.begin(machineId);
  let sessions: RunningSession[] = [];
  try {
    sessions = machineId === LOCAL_MACHINE_ID
      ? await window.devdeck.cockpit.liveSessions()
      : await window.devdeck.machine(machineId).cockpit.liveSessions();
  } catch { return; }
  if (sessionReads.current(machineId, token)) await adoptAnnounced(machineId, sessions, token);
}

/**
 * Bring this deck in line with what is ACTUALLY running on a machine.
 *
 * A terminal can be started by the person sitting at a machine or by a paired one, and whoever did not
 * start it would otherwise never learn it exists — the host would show an agent working with no tile,
 * and a viewer would connect to a busy machine and see nothing going on. The pty table on each machine
 * is the source of truth, and both sides reconcile against it through this one function.
 *
 * Adoption only ADDS. A session missing from the list is not closed here: the list arrives from one
 * machine and this deck may hold tiles from several, and an absent entry is far more often "not that
 * machine's session" than "gone".
 */
export async function syncMachineSessions(machineId: string, sessions: readonly RunningSession[], stillCurrent: () => boolean = () => true): Promise<number> {
  const known = new Set(live.keys());
  let adopted = 0;
  for (const info of sessions) {
    // A newer announcement superseded this one while an earlier tile was being built: what this list
    // says is running may already be wrong, and the newer list is reconciled in its own turn.
    if (!stillCurrent()) break;
    const id = info.id; // already qualified by the link when it came from another machine
    // Closed here a moment ago; the machine listing it has not caught up yet (see CloseTombstones).
    if (closedTiles.has(machineId, id)) continue;
    if (known.has(id)) {
      const held = live.get(id);
      if (held && info.instanceId && held.labelVersion && info.instanceId !== held.labelVersion.instanceId) rebindTile(held, id);
      if (held) { held.detachedAt = null; held.openedSessionId = info.sessionId; held.session.agentId = toAgentId(info.agentId) ?? held.session.agentId; }
      syncAdoptedLabel(machineId, id, info.label ?? null, info);
      continue;
    }
    // The same conversation, already held here as a tile whose terminal went away with its machine:
    // the machine restarted and restored it under a new id. Rebind rather than add a second tile next
    // to a dead one — that pair, per conversation, was what a host restart left behind.
    const stale = info.sessionId
      ? [...live.values()].find((l) => sameScope({ machineId: l.machineId, projectPath: l.session.projectPath, agentId: l.session.agentId }, { ...info, machineId }) && l.detachedAt !== null && l.openedSessionId === info.sessionId)
      : undefined;
    if (stale) { rebindTile(stale, id); syncAdoptedLabel(machineId, id, info.label ?? null, info); continue; }
    // A tile this deck is still holding as "previous" for the same conversation should become live
    // rather than sit next to it as a stale duplicate.
    const saved = restorable.find((r) => sameScope(r, { ...info, machineId }) &&
      (!!r.sessionId && r.sessionId === info.sessionId || !!info.instanceId && r.runtimeId === info.instanceId));
    const ok = await createSession({
      path: info.projectPath,
      name: saved?.name ?? basename(info.projectPath),
      staleLevel: 'neutral', branch: null, dirty: 0,
      sessionId: info.sessionId,
      mode: 'auto',
      agentId: toAgentId(info.agentId) ?? 'claude',
      machineId,
      adoptId: id,
      tileId: saved?.tileId,
      // What the machine running it calls the session. Without this every session on one repository
      // arrives under that repository's folder name, so sessions the user deliberately named apart
      // are indistinguishable here — the exact problem adoption was supposed to solve.
      label: info.label ?? null,
      instanceId: info.instanceId, labelRevision: info.labelRevision,
      pinned: saved?.pinned,
      background: true,
    });
    if (ok) adopted += 1;
  }
  return adopted;
}

/** Every deck, including the host window, follows the owner. Draft input is separate from committed state. */
function syncAdoptedLabel(machineId: string, id: string, label: string | null, version?: unknown): void {
  const l = live.get(id);
  if (!l || l.machineId !== machineId) return;
  if (hasLabelVersion(version)) {
    if (!acceptsLabelVersion(l.labelVersion, version)) return;
    l.labelVersion = { instanceId: version.instanceId, labelRevision: version.labelRevision };
  } else if (l.labelVersion) return;
  const next = normalizeSessionLabel(label);
  if (l.customLabel === next) return;
  l.customLabel = next;
  persist();
  // Do not replace a user's input while another device commits. Escape reveals the latest owner value.
  if (editingId !== id) { renderList(); renderHeader(); }
}

/** Mark a tile whose terminal is gone on the machine that owned it. */
export function noteSessionsGone(machineId: string, aliveIds: readonly string[]): void {
  const alive = new Set(aliveIds);
  let retired = 0;
  for (const [id, l] of [...live]) {
    if (l.machineId !== machineId) continue;
    if (alive.has(id)) continue;
    // Gone across a disconnect — with or without an exit seen on the way down: the machine came back
    // without it. A dead tile that looks alive is the worst answer; a saved entry is one click away.
    if (l.detachedAt !== null) { retireToPrevious(l); retired += 1; continue; }
    if (l.session.status === 'exited') continue;
    l.session.status = 'exited';
    l.session.activity = 'exited';
  }
  const kept = [...live.values()].filter((l) => l.machineId === machineId && !alive.has(l.session.id)).map((l) => `${l.session.id.slice(-12)}:${l.session.status}:${l.detachedAt === null ? 'attached' : 'detached'}`);
  window.devdeck.logDiagnostic(`gone ${machineName(machineId)} alive=${aliveIds.length} retired=${retired} kept=[${kept.join(' ')}]`, 'info', 'link');
  if (retired > 0) {
    persist();
    toast(tr('cockpit.stale_to_previous', { n: String(retired), machine: machineName(machineId) }));
  }
  renderAll();
  updateRailBadge();
}

/**
 * Bytes a tile produced while its repaint was in flight.
 *
 * Capped at the same size as the machine-side scrollback: a session streaming hard through a slow
 * round trip must not grow this without bound, and once it has produced more than a whole screen's
 * worth the older held bytes no longer matter.
 */
const REPLAY_HOLD_BYTES = 256 * 1024;

function holdForReplay(l: Live, chunk: string): void {
  const held = l.replayPending!;
  held.push(chunk);
  let total = held.reduce((n, part) => n + part.length, 0);
  while (total > REPLAY_HOLD_BYTES && held.length > 1) total -= held.shift()!.length;
}

/** Release held output, in order, and go back to writing straight through. */
function flushReplayHold(l: Live): void {
  const held = l.replayPending;
  l.replayPending = null;
  if (held?.length) l.term.write(held.join(''));
  l.screenDirtyAt = Date.now(); // the replayed screen (and anything held behind it) is on the terminal now
}

/**
 * Write a running session's recent output into a freshly attached terminal.
 *
 * This one ADOPTS the screen's geometry instead of demanding its own. The terminal is empty — there
 * is nothing on it to be corrupted — and the session may well be running on another machine, at a
 * size this deck has not been told yet. Sizing to what the bytes were drawn for paints them right the
 * first time; the layout pass that follows negotiates the size properly (see followPtySize).
 */
async function replayInto(id: string, machineId: string, term: Terminal): Promise<void> {
  let screen: PtyScreen | null = null;
  try {
    screen = await fetchScreen(id, machineId, term);
  } finally {
    // The hold is released on EVERY path. A tile whose repaint failed must go back to writing what
    // its session says — a terminal that silently stopped printing is worse than one missing history.
    const l = live.get(id);
    if (l && l.term === term) {
      if (screen?.data) {
        if (screen.cols !== term.cols || screen.rows !== term.rows) term.resize(screen.cols, screen.rows);
        term.write(screen.data);
      }
      flushReplayHold(l);
    }
  }
}

/** A machine's remembered screen for one session, and the geometry it was drawn for. */
interface PtyScreen { data: string; cols: number; rows: number }

/** How long to wait for conpty's post-resize repaint before giving up and painting nothing. */
const REPAINT_WAIT_MS = 400;
const REPAINT_POLL_MS = 50;

/**
 * Ask a machine for the screen it is holding, with the geometry it was drawn for.
 *
 * A machine on an older build has no `sessionScreen` and refuses the call; it still has the bytes.
 * Those are taken as this terminal's own size — no worse than before that machine learned to report
 * it, and better than refusing to paint anything at all. Two machines on different builds have to go
 * on working: they update independently, and one of them updating is exactly when this runs.
 */
async function fetchScreen(id: string, machineId: string, term: Terminal): Promise<PtyScreen | null> {
  const deck = machineId === LOCAL_MACHINE_ID ? window.devdeck.cockpit : window.devdeck.machine(machineId).cockpit;
  const target = machineId === LOCAL_MACHINE_ID ? id : parseRemoteId(id).hostId;
  try {
    const screen = await deck.sessionScreen(target);
    if (screen && screen.cols > 0) return screen;
  } catch { /* older build, or the call was refused — fall back below */ }
  try {
    const data = await deck.sessionBuffer(target);
    return typeof data === 'string' ? { data, cols: term.cols, rows: term.rows } : null;
  } catch { return null; }
}

/**
 * The screen a machine is holding — but only once it is one this terminal may paint.
 *
 * Terminal output is not size-independent text: conpty paints by absolute cursor address, computed
 * for the width it had at the time, so bytes drawn at 165 columns replayed into an 80-column terminal
 * land in the wrong places with the older, wider paint still showing through underneath. That is the
 * split screen this whole path exists to repair, and replaying blind is how it was being CAUSED.
 *
 * Unlike a fresh attach this cannot simply adopt the geometry: the terminal already has a size that
 * the pane and every other view agreed on. A mismatch here is momentary — changing the size makes
 * that machine drop what it remembers, and conpty refills it with a full repaint a frame or two later
 * — so it waits for the screen that belongs to the size this terminal is at.
 */
async function sessionScreen(id: string, machineId: string, term: Terminal): Promise<PtyScreen | null> {
  const deadline = Date.now() + REPAINT_WAIT_MS;
  for (;;) {
    const screen = await fetchScreen(id, machineId, term);
    if (!screen) return null;
    if (screen.data && screen.cols === term.cols && screen.rows === term.rows) return screen;
    if (Date.now() >= deadline) return null;
    await new Promise((r) => setTimeout(r, REPAINT_POLL_MS));
  }
}

/**
 * Repaint the tiles of a machine that has just (re)connected.
 *
 * A dropped link does not stop its sessions: they keep running and keep producing output that nobody
 * is there to forward, and re-attaching replays none of it. So a tile that was mid-turn came back
 * frozen at the instant of the drop, with the rest of that turn lost — looking exactly like a session
 * that had gone quiet. The host also hangs up on a viewer outright when its output backlog overflows,
 * telling it to "reattach to resync"; nothing ever did. The host's own scrollback IS that screen, so
 * reset and repaint from it.
 *
 * The snapshot of `live` is taken synchronously, before any await, so tiles that the connect handler
 * is concurrently ADOPTING (which paint themselves) are never repainted twice.
 */
async function resyncMachineTiles(machineId: string): Promise<void> {
  // A tile already mid-repaint (one being adopted as this connect is handled) is skipped: it is
  // fetching the very same screen, and painting it twice is the duplication this all exists to stop.
  const tiles = [...live.values()].filter((l) => l.machineId === machineId && l.session.status !== 'exited' && !l.replayPending);
  await repaintAll(tiles);
}

/**
 * How many tiles may be repainting at once.
 *
 * Repaints were run one after another, each waiting for the whole of the previous one. That is nearly
 * free for a tile on this machine and very much not for a tile on another: every one costs a round
 * trip plus up to a screenful of bytes back, so a dozen sessions on a reconnecting machine served
 * their round trips strictly end to end — and the deck sat there for as long as that took. They are
 * independent of each other, so they overlap; bounded rather than unbounded because a dozen
 * simultaneous screen requests is exactly the burst a host's send buffer is sized to refuse.
 */
const REPAINT_CONCURRENCY = 4;

/** Repaint tiles with a few in flight at once, in the order given. */
async function repaintAll(tiles: Live[]): Promise<void> {
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(REPAINT_CONCURRENCY, tiles.length) }, async () => {
    for (;;) {
      const i = next++;
      if (i >= tiles.length) return;
      await repaintTile(tiles[i]);
    }
  }));
}

/**
 * Put one tile's screen back under it: re-assert this view's size on the pty, then reset and repaint
 * from the session's own recent output.
 *
 * Both halves matter, and the first is the one that repairs a corrupted screen. A pty has ONE size
 * while any number of views can be attached to it — this deck, and every machine watching the same
 * session over the link — so whichever view laid out last leaves the pty at ITS size, and the others
 * keep drawing at a width the pty no longer has. Measured: forcing a live 165-column tile's pty to 70
 * leaves the rows past column 70 holding the previous, wider paint while the new one is drawn over
 * the left of them — the split screen this is reported as. Re-asserting the size makes ConPTY repaint
 * at the width this terminal actually is, and the repaint is held until the reset lands so the two do
 * not interleave.
 */
async function repaintTile(tile: Live, assertSize = true): Promise<void> {
  const id = tile.session.id;
  if (assertSize) window.devdeck.cockpit.resize(id, tile.term.cols, tile.term.rows);
  tile.replayPending = []; // hold the resumed stream until the screen is back under it
  let screen: PtyScreen | null = null;
  try {
    screen = await sessionScreen(id, tile.machineId, tile.term);
  } finally {
    const still = live.get(id);
    if (still && still.term === tile.term) {
      // Only a screen drawn for THIS size gets painted. When there is none — the size just changed and
      // conpty's repaint has not landed yet — the terminal is left exactly as it is and the repaint,
      // which is being held right now, becomes the new screen a moment later. Resetting to a blank
      // rectangle in the hope that something arrives is how a session ends up showing nothing at all.
      if (screen?.data) { still.term.reset(); still.term.write(screen.data); }
      flushReplayHold(still);
    } else {
      tile.replayPending = null; // the tile was closed or rebuilt while we asked
    }
  }
}

/**
 * Redraw every open terminal — what the toolbar's Refresh does for the cockpit.
 *
 * Refresh reloaded the project deck and nothing else, so a terminal left showing two paints on top of
 * each other had no way back short of closing the session. It is the obvious button to reach for, and
 * users did reach for it. Tiles mid-repaint are skipped: they are already doing this.
 */
async function redrawCockpitTerminals(): Promise<number> {
  const tiles = [...live.values()].filter((l) => l.session.status !== 'exited' && !l.replayPending);
  // Sizes first, from one measurement, so a pane that changed while the cockpit was off screen is not
  // baked into the repaint.
  for (const l of live.values()) l.ptyCap = null; // a view that was holding these down may be long gone
  layoutTerminals();
  await repaintAll(tiles);
  return tiles.length;
}

/** Pull a session's model + active-time + summary from its log (for the header/list). Cheap; called on open/select + a slow tick. */
async function refreshMeta(id: string): Promise<void> {
  const l = live.get(id); if (!l || !l.openedSessionId) return;
  let meta: SessionMetaView;
  // Only ask the (opt-in, paid) AI summarizer to generate once the turn is over: mid-turn the log is
  // half-written and every 30s tick would spend another call. Main still returns the cached line.
  const wantAi = l.session.activity !== 'working';
  try { meta = await deckFor(l.machineId).cockpit.sessionMeta(l.session.projectPath, l.openedSessionId, l.session.agentId, wantAi); } catch { return; }
  if (l.meta?.model === meta.model && l.meta?.activeMs === meta.activeMs && l.meta?.contextTokens === meta.contextTokens
    && l.meta?.summary === meta.summary) return; // unchanged → no re-render
  l.meta = meta;
  // Not while a rename is open: the header IS the editor, and rebuilding it under the person's
  // hands re-selected everything they had typed (and broke an IME composition mid-syllable).
  if (!editingId) { renderList(); renderHeader(); }
}

/** A session's folder is one of DevDeck's parallel workspaces: `<repo>/.claude/worktrees/<name>`. */
const WORKTREE_PATH_RE = /^(.*)[\\/]\.claude[\\/]worktrees[\\/]([^\\/]+)$/;

/** Refresh what a workspace session has done, for its header. */
async function refreshWorktree(id: string): Promise<void> {
  const l = live.get(id); if (!l || !WORKTREE_PATH_RE.test(l.session.projectPath)) return;
  const info = await deckFor(l.machineId).cockpit.worktreeInfo(l.session.projectPath).catch(() => null);
  const next = info ? { files: info.changes.files, commits: info.changes.commits, dirty: info.changes.dirty, branch: info.worktree.branch } : null;
  if (JSON.stringify(next) === JSON.stringify(l.worktree)) return;
  l.worktree = next;
  if (l.session.id === selectedId && !editingId) renderHeader();
}

/** "New session in a separate workspace": a git worktree on its own branch, and a session in it. */
async function addSessionInWorktree(): Promise<void> {
  const l = selectedId ? live.get(selectedId) : null; if (!l) return;
  const s = l.session;
  // From a workspace session, the new one starts from the same project, not inside the workspace.
  const repo = WORKTREE_PATH_RE.exec(s.projectPath)?.[1] ?? s.projectPath;
  toast(tr('cockpit.worktree_creating'));
  const res: { worktree?: import('../main/worktrees').Worktree; error?: string } = await deckFor(l.machineId).cockpit.createWorktree(repo).catch((e: unknown) => ({ error: String(e) }));
  if (!res.worktree) {
    toast(res.error === HOST_TOO_OLD ? tr('cockpit.worktree_host_too_old', { machine: machineName(l.machineId) }) : tr('cockpit.worktree_failed', { reason: res.error ?? '' }));
    return;
  }
  const w = res.worktree;
  const name = `${basename(repo)} ⎇ ${w.branch.replace(/^devdeck\//, '')}`;
  await createSession({ path: w.path, name, staleLevel: s.staleLevel, branch: w.branch, dirty: 0, mode: 'new', agentId: s.agentId, machineId: l.machineId });
  toast(tr('cockpit.worktree_created', { branch: w.branch }));
}

/**
 * Clean up a workspace: close its session, then remove the folder and its branch. What would be lost
 * is said in the one question asked; work that exists nowhere else goes only on an explicit yes.
 */
async function cleanUpWorktree(id: string): Promise<void> {
  const l = live.get(id); if (!l) return;
  const deck = deckFor(l.machineId);
  const path = l.session.projectPath;
  const info = await deck.cockpit.worktreeInfo(path).catch(() => null);
  if (!info) { toast(tr('cockpit.worktree_unknown')); return; }
  const c = info.changes;
  const losing = c.dirty > 0 || c.commits > 0;
  const base = info.worktree.baseBranch ?? info.worktree.baseCommit.slice(0, 8);
  // Only what is actually there: "0 commits" is not something that will be lost.
  const what = [
    c.dirty > 0 ? tr('cockpit.worktree_part_dirty', { n: String(c.dirty) }) : '',
    c.commits > 0 ? tr('cockpit.worktree_part_commits', { n: String(c.commits), base }) : '',
  ].filter(Boolean).join(', ');
  const question = losing
    ? tr('cockpit.worktree_cleanup_losing', { what, branch: info.worktree.branch, base })
    : tr('cockpit.worktree_cleanup_clean', { branch: info.worktree.branch });
  if (!(await confirmDialog(question, tr(losing ? 'cockpit.worktree_delete_anyway' : 'cockpit.worktree_cleanup')))) return;
  closeSession(id);
  // The session's processes take a moment to end, and Windows holds the folder until they have.
  let out: { removed: boolean; reason?: string; error?: string } = { removed: false };
  for (let attempt = 0; attempt < 12; attempt++) {
    out = await deck.cockpit.removeWorktree(path, losing);
    if (out.removed || (out.reason !== 'running' && out.reason !== 'error')) break;
    await new Promise((r) => setTimeout(r, 500));
  }
  toast(out.removed ? tr('cockpit.worktree_removed', { branch: info.worktree.branch }) : tr('cockpit.worktree_remove_failed', { reason: out.error ?? out.reason ?? '' }));
}
/** Re-resolve WHICH on-disk conversation a live tile is actually writing to. /clear starts a
 *  brand-new session id in the same terminal, so the open-time id goes permanently stale — persisting
 *  it made a restart/update restore the PAST conversation. Evidence-gated (pickDriftedSessionId in
 *  main): adopts a new id only when this tile streamed output, its own file did not move, and exactly
 *  one unclaimed file born after the tile opened moved in lockstep with the tile's output. */
async function refreshSessionId(id: string): Promise<void> {
  const l = live.get(id); if (!l || (l.session.agentId !== 'claude' && l.session.agentId !== 'codex') || l.session.status === 'exited') return;
  const since = l.idCheckAt;
  if (l.lastDataAt <= since) return; // no output since the last check — nothing moved on our behalf
  l.idCheckAt = Date.now(); // advance BEFORE the async hop so overlapping calls can't double-adopt
  const claimedIds = [...live.values()].filter((o) => o !== l).map((o) => o.openedSessionId).filter((x): x is string => !!x);
  let next: string | null = null;
  try {
    next = await deckFor(l.machineId).cockpit.liveSessionId(l.session.projectPath, {
      currentId: l.openedSessionId, claimedIds, openedAtMs: l.openedAt, sinceMs: since, lastDataAtMs: l.lastDataAt, agentId: l.session.agentId,
      // The bare id the owning machine minted, so it can record the drift against its own pty.
      ptyId: parseRemoteId(id).hostId,
    });
  } catch { return; }
  if (!next || next === l.openedSessionId || !live.has(id)) return; // tile may have closed mid-await
  l.openedSessionId = next;
  persist(); // the drifted id is exactly what a quit would have frozen — save the corrected one now
  publishCockpitNavigation();
  if (selectedId === id) publishSessionSelection(l);
  void refreshMeta(id); // model/context % must now read the NEW conversation, not the stale file
}

/** Re-detect WHICH AGENT a live tile is running. The tile's shell outlives the agent (`-NoExit`), so a
 *  user can finish one agent and type another at the leftover prompt — the tile then kept its launch-time
 *  provider forever, mislabeling the conversation and sending its usage/session reads to the wrong
 *  store. Main answers from the pty's process tree; null (bare prompt / probe failed) keeps what we have.
 *  On a change the tile's session id is dropped: it named a conversation in the OLD provider's store,
 *  and the id probe re-adopts the new provider's live one on the next tick. */
async function refreshProvider(id: string, opts: { onlyIfOutput?: boolean } = {}): Promise<void> {
  const l = live.get(id); if (!l || l.session.status === 'exited') return;
  // Main answers off a listing of every process (PowerShell on Windows, ~500 ms); only a tile that
  // printed since the last probe can be running something else.
  if (opts.onlyIfOutput && !agentProbeDue({ lastDataAt: l.lastDataAt, probedAt: l.providerCheckAt })) return;
  l.providerCheckAt = Date.now(); // before the hop: output during the probe is seen next tick, not lost
  let actual: AgentId | null = null;
  try { actual = await deckFor(l.machineId).cockpit.liveAgent(id); } catch { return; }
  if (!actual || actual === l.session.agentId || !live.has(id)) return; // tile may have closed mid-await
  l.session.agentId = actual;
  l.openedSessionId = null;
  l.meta = null;
  persist();
  publishCockpitNavigation();
  if (selectedId === id) publishSessionSelection(l);
  if (selectedId === id) setActiveUsageProvider(actual); // the footer must follow the tile's REAL provider
  // Not while a rename is open: the header IS the editor, and rebuilding it under the person's
  // hands re-selected everything they had typed (and broke an IME composition mid-syllable).
  if (!editingId) { renderList(); renderHeader(); }
}

/** Await a provider + drift check for every live tile — the update-restart path calls this right before
 *  it snapshots liveSessionsForPersist, so the relaunch restores each tile under the agent it is
 *  ACTUALLY running, pointed at the post-/clear conversation. */
export async function refreshLiveSessionIds(): Promise<void> {
  await Promise.all([...live.keys()].map(async (id) => { await refreshProvider(id); await refreshSessionId(id); }));
}

/** Pull a session's CURRENT git branch + dirty count by project path, so a RESTORED session — which is
 *  re-created with no branch — and in-terminal branch switches both show the live branch instead of "-". */
async function refreshGit(id: string): Promise<void> {
  const l = live.get(id); if (!l) return;
  let info: { branch: string | null; dirty: number } | null;
  try { info = await deckFor(l.machineId).cockpit.gitInfo(l.session.projectPath); } catch { return; }
  if (!info) return; // main refused the path (allowlist guard)
  if (l.session.branch === info.branch && l.session.dirty === info.dirty) return; // unchanged → no re-render
  l.session.branch = info.branch;
  l.session.dirty = info.dirty;
  // Not while a rename is open: the header IS the editor, and rebuilding it under the person's
  // hands re-selected everything they had typed (and broke an IME composition mid-syllable).
  if (!editingId) { renderList(); renderHeader(); }
}
// The 30s tick: skip exited sessions — their model/branch can't change, so re-reading their log +
// re-spawning git every tick is pure waste (matters most with many concurrent sessions).
// The provider check runs BEFORE the id check so a re-attributed tile resolves its new id against the
// right store on the same tick (one process listing in main is shared by every tile).
let metaTick = 0;
function refreshAllMeta(): void {
  if (editingId) return;
  const tick = metaTick++;
  for (const [id, l] of live) {
    if (l.session.status === 'exited') continue;
    // The agent probe lists every process on the machine; a tile that printed nothing cannot have
    // changed agent, so it keeps what it has (the update-restart path still probes every tile).
    void refreshProvider(id, { onlyIfOutput: true }).then(() => refreshSessionId(id));
    void refreshMeta(id);
    // Git is two processes per tile, more for a workspace: the selected tile every tick, the
    // others' rows every fourth, none while the window is hidden. A select refreshes at once.
    if (gitRefreshDue({ tick, selected: id === selectedId, windowHidden: document.hidden })) { void refreshGit(id); void refreshWorktree(id); }
  }
}

/**
 * Hide every terminal in the pane, by DOM rather than by walking `live`.
 *
 * The terminals are stacked (`position: absolute; inset: 0`), so anything left showing covers the
 * selected one. Walking the map cannot hide a terminal the map has lost — and that is precisely the
 * one that would otherwise be drawn, blank, over the session the user is looking at.
 */
function hideAllTerminals(): void {
  termsEl.querySelectorAll('.ck-term').forEach((el) => el.classList.remove('show'));
}

function select(id: string): void {
  if (selectedId !== id && findBar && !findBar.classList.contains('hidden')) closeFindBar(); // find decorations belong to the previous session
  selectedId = id;
  const selected = live.get(id);
  // Opening a session counts as activity for the sidebar's recency order even when nothing is typed —
  // "the one I was last in" is exactly what the user is looking for at the top of a group.
  if (selected) { selected.lastSelectedAt = Date.now(); publishSessionSelection(selected); }
  // The always-on usage footer reports the provider of the session you're working in — hand it over
  // on every selection change (a Claude tile must not be captioned with Codex's percentage).
  setActiveUsageProvider(live.get(id)?.session.agentId ?? null);
  hideAllTerminals();
  selected?.el.classList.add('show');
  // Hidden and shown again inside one frame (a re-select), no observer tells xterm it was ever away.
  if (selected) renderGuards.get(selected.el)?.redrawIfSkipped();
  mainEl.classList.toggle('has-session', live.size > 0);
  renderList(); renderHeader();
  void refreshMeta(id);
  void refreshGit(id);
  void refreshWorktree(id);
  void refreshImages(); // renderHeader pointed the strip at this session; a re-select re-reads it too
  markSelectedTerminal();
  void refreshTimeline();
  // Selecting a tile is when its provider is most visible (header mark + usage footer) — re-check it
  // here too instead of waiting up to 30s for the tick. Main's listing is cached, so this is cheap.
  void refreshProvider(id);
  // Every tile is already the pane's size (layoutTerminals keeps them all there), so selecting one
  // normally resizes nothing — the schedule is here for the case where the pane changed while the
  // cockpit was off screen and nothing has measured it yet.
  scheduleLayout();
  requestAnimationFrame(() => live.get(id)?.term.focus());
}

/**
 * How long the pane must hold still before the terminals are re-sized.
 *
 * Every PTY resize makes conpty re-emit the whole screen. Two resizes close together therefore put
 * two repaints — at DIFFERENT sizes — into one buffer, and what the user is left looking at is two
 * frames drawn over each other: half-erased status lines, a separator struck through the middle of a
 * sentence, the same block twice. A window drag-resize used to fire dozens of these per second. Every
 * trigger goes through one trailing debounce so a settling layout yields ONE fit and ONE repaint.
 */
const LAYOUT_SETTLE_MS = 200;
let layoutTimer: ReturnType<typeof setTimeout> | undefined;

/** Coalesce every re-fit trigger — pane resize, view switch, session select — into one settled pass. */
function scheduleLayout(): void {
  clearTimeout(layoutTimer);
  layoutTimer = setTimeout(layoutTerminals, LAYOUT_SETTLE_MS);
}

/**
 * Size EVERY open terminal to the pane, from one measurement.
 *
 * Fitting only the selected tile left every other one at whatever size the pane had when it was last
 * on screen — so clicking a session resized its pty right at that moment, and conpty answered with a
 * full repaint over whatever the agent happened to be drawing. With a dozen sessions open, one window
 * resize meant a dozen such repaints, each detonating under the user's cursor. Tiles share one pane
 * and one font, so one measurement is the correct size for all of them; applying it to all at once
 * means switching sessions resizes nothing at all.
 */
/** The last measured size of the shared pane — what any tile could show, measured or not. */
let paneDims: TerminalDims | null = null;

function layoutTerminals(): void {
  if (!termsEl || termsEl.clientHeight <= 0) return; // pane hidden — xterm measures 0; showCockpit() re-runs this
  // The measurement has to come from a VISIBLE tile: FitAddon reads getComputedStyle, which is 0 on a
  // display:none element. The selected tile is normally that one, but there is a window during an open
  // where the previous selection is already hidden and the new tile is not in `live` yet — measuring
  // the hidden one there would hand every terminal a size taken from nothing.
  const selected = selectedId ? live.get(selectedId) : null;
  const shown = selected?.el.classList.contains('show') ? selected : [...live.values()].find((l) => l.el.classList.contains('show'));
  if (!shown) return;
  // The pane is on screen and so is this tile: a draw skipped on a stale answer (the deck opened in the
  // same task that last found it hidden) is paid here at the latest.
  renderGuards.get(shown.el)?.redrawIfSkipped();
  const dims = shown.fit.proposeDimensions();
  if (!dims || !Number.isFinite(dims.cols) || !Number.isFinite(dims.rows)) return; // nothing measurable yet
  const pane = { cols: dims.cols, rows: dims.rows };
  // A cap records "another view is watching this session in a smaller window", and nothing tells us
  // when that view closes its session or its window — so a cap kept forever leaves a terminal drawing
  // in 80 columns of a 165-column pane, with the rest blank, and no way back: the tile is already at
  // min(pane, cap), so the loop below skips it and never asks for anything larger. A real layout
  // change is the moment to stop guessing and propose the pane again; if that other view is still
  // there and still smaller, it answers by claiming the size back, which costs exactly one round.
  if (!paneDims || paneDims.cols !== pane.cols || paneDims.rows !== pane.rows) {
    for (const l of live.values()) l.ptyCap = null;
  }
  paneDims = pane;
  for (const l of live.values()) {
    // A session that ANOTHER view is watching in a smaller window stays at that view's size. Raising
    // it back to this pane would only be answered by that view lowering it again (see followPtySize),
    // so every session switch here would cost the whole exchange — and two repaints on both machines.
    // The cap is dropped when a machine comes or goes, and by Refresh.
    const target = l.ptyCap
      ? { cols: Math.min(pane.cols, l.ptyCap.cols), rows: Math.min(pane.rows, l.ptyCap.rows) }
      : pane;
    if (l.term.cols === target.cols && l.term.rows === target.rows) continue; // already right — never make conpty repaint for nothing
    // xterm drops the text selection on resize, and a layout pass can fire in the background (usage-bar
    // toggle, header-pill reflow via the ResizeObserver, window resize) — silently clearing a selection
    // the user is about to Ctrl+C-copy, so the copy falls through to SIGINT. Preserve it across a
    // HEIGHT-ONLY fit (cols unchanged → buffer coords stay valid; a width change reflows the buffer).
    const sel = l === shown && l.term.hasSelection() ? l.term.getSelectionPosition() : undefined;
    const keepsColumns = l.term.cols === target.cols;
    l.term.resize(target.cols, target.rows);
    if (sel && keepsColumns) {
      const len = selectionCellLength(sel.start, sel.end, l.term.cols);
      if (len > 0) l.term.select(sel.start.x, sel.start.y, len); // copy-on-select ignores this (no mouse gesture)
    }
    window.devdeck.cockpit.resize(l.session.id, target.cols, target.rows);
  }
}

// How many drawn rows the spinner scan reads, counted up from the LAST NON-EMPTY live row — not from
// the bottom of the screen, which is blank whenever the session's content is short. Claude draws its
// spinner just above the input box/status bar, well inside this window.
const SCREEN_TAIL_ROWS = 12;
/** The tail of what's actually drawn on the live screen — ground truth for "is the spinner still there". */
function liveScreenTail(l: Live): string {
  const buf = l.term.buffer.active;
  const top = buf.baseY;
  let last = top + l.term.rows - 1;
  while (last >= top && (buf.getLine(last)?.translateToString(true) ?? '') === '') last--;
  if (last < top) return '';
  let out = '';
  for (let i = Math.max(top, last - SCREEN_TAIL_ROWS + 1); i <= last; i++) out += (buf.getLine(i)?.translateToString(true) ?? '') + '\n';
  return out;
}

function tickActivity(): void {
  const now = Date.now();
  let changed = false;
  for (const l of live.values()) {
    const prev = l.session.activity;
    // Reading the screen walks up to 12 rows of the terminal's buffer; a tile whose terminal was not
    // written to since the last tick (and a moment for xterm to draw it) still shows what it showed then.
    if (screenScanDue({ writtenAt: l.screenDirtyAt, scannedAt: l.screenScanAt })) { l.screenScanAt = now; l.screenText = liveScreenTail(l); }
    const screenText = l.screenText;
    // spinnerReliable: only Claude's spinner glyph is one we match, so only there can we trust "spinner
    // gone ⇒ turn" and skip the timing hysteresis (avoids 작업중 lingering ~10s after each Claude turn).
    const next = l.offline && l.session.status !== 'exited' ? 'offline'
      // The agent's own word beats any reading of its screen.
      : l.native && l.session.status !== 'exited' ? activityFromProgramStatus(l.native.status, l.native.since, now, IDLE_MS)
      : computeActivity({
      exited: l.session.status === 'exited', lastDataAt: l.lastDataAt, lastInputAt: l.lastInputAt, now,
      recentOutput: l.recentOutput, screenText, prev: prev === 'offline' ? 'idle' : prev, spinnerReliable: l.session.agentId === 'claude',
    });
    const updateReady = l.session.status !== 'exited' && agentUpdateReady(l.session.agentId, screenText);
    const updateFailed = l.session.status !== 'exited' && !updateReady && agentUpdateFailed(l.session.agentId, screenText);
    if (updateFailed !== l.updateFailed) {
      l.updateFailed = updateFailed;
      if (l.session.id === selectedId && !editingId) renderHeader();
    }
    if (updateReady !== l.updateReady) {
      l.updateReady = updateReady;
      if (!updateReady) l.updateWhenIdle = false;
      if (l.session.id === selectedId && !editingId) renderHeader();
    }
    // Asked for while the agent was mid-turn: restart the moment the turn is over, not in the middle.
    if (l.updateWhenIdle && !claudeUpdateRunning && next !== 'working' && next !== 'offline' && next !== 'exited') {
      l.updateWhenIdle = false;
      void restartSession(l.session.id, false);
    }
    if (next !== prev) {
      l.session.activity = next; changed = true;
      if (l.session.id === selectedId) headerEl.querySelector('.ck-qr-btn')?.classList.toggle('ready', next === 'turn' || next === 'idle');
      // A turn just ended: whatever it looked at is in the transcript now.
      if (prev === 'working' && l.session.id === selectedId) { void refreshImages(); void refreshTimeline(); }
      // A turn just finished → a new assistant model may have been logged; refresh so the sidebar model
      // isn't stuck on the previous turn's model after a /model switch (only otherwise refreshed on the
      // 30s tick). The drift check rides along so a /clear is adopted within seconds of the next turn,
      // not up to 30s later (a quit inside that window would still have frozen the stale id).
      if (next === 'turn' && prev === 'working') {
        void refreshSessionId(l.session.id); void refreshMeta(l.session.id);
        // The AI summary is generated off this very refresh and takes ~8-10s to come back. Ask once
        // more when it should be ready, so the row updates now instead of on the next 30s tick.
        if (aiSummaryEnabled && summaryEnabled) {
          const sid = l.session.id;
          setTimeout(() => { if (live.has(sid)) void refreshMeta(sid); }, 15_000);
        }
      }
      // The agent just started waiting on the user → OS notification (click = jump to that session).
      if (shouldNotifyAttention({ prev, next, trayAlert: trayAlertMode, windowFocused: document.hasFocus() })) notifyAttention(l);
    }
  }
  // Don't rebuild the list mid-rename (it would recreate the <input> and clobber what's being typed).
  if (changed) { if (!editingId) renderList(); updateRailBadge(); }
}

function renderAll(): void { renderList(); renderHeader(); }

function renderList(): void {
  const search = (searchEl?.value ?? '').toLowerCase();
  const liveSessions = [...live.values()].map((l) => l.session);
  const liveIds = new Set(liveSessionsForPersist().map(conversationKey));
  // Previous (restorable) sessions, excluding any whose specific session id is currently live (siblings of
  // the same project stay — dedupe is per session id, not per path).
  const prev = restorable.filter((r) => !(r.sessionId && liveIds.has(conversationKey(r)))
    && (r.name.toLowerCase().includes(search) || (r.label ?? '').toLowerCase().includes(search)));

  // Display name = custom label (if renamed) else folder name; then #N only where two would read alike.
  const liveLive = [...live.values()];
  const union = [...liveLive.map((l) => l.customLabel || l.session.name), ...prev.map((r) => r.label || r.name)];
  const labels = numberCollidingNames(union);
  liveLabels = new Map(liveLive.map((l, i) => [l.session.id, labels[i]]));
  const prevLabels = prev.map((_r, i) => labels[liveLive.length + i]);

  // Skip the full DOM rebuild when nothing the list shows has changed (this runs on every 1s activity
  // tick + per-session meta/git refresh, so most calls become no-ops once the deck settles).
  // The sidebar is published from BEHIND this gate too: everything it shows is in the signature, so
  // an unchanged signature is an unchanged sidebar, and rebuilding its item list to find that out
  // was the single largest thing this function did on a quiet deck.
  const sig = cockpitListSignature(
    liveLive.map((l) => ({
      id: l.session.id, activity: l.session.activity, label: liveLabels.get(l.session.id) ?? '', dirty: l.session.dirty,
      branch: l.session.branch, model: friendlyModel(l.meta?.model ?? null), agentId: l.session.agentId, selected: l.session.id === selectedId, pinned: l.pinned,
      ctx: contextPercent(l.meta?.contextTokens ?? 0, windowFor(l.meta)),
      summary: l.meta?.summary ?? null,
    })),
    prev.map((r, i) => ({ key: r.tileId, label: prevLabels[i], agentId: r.agentId, pinned: r.pinned === true, gone: missingConversations.has(prevKey(r)) })),
    currentLang(), search,
  ) + `\nedit:${editingId ?? ''}`; // a row being renamed becomes an <input> — also part of what the list renders
  if (sig === lastListSig) return;
  lastListSig = sig;
  publishCockpitNavigation();

  // #ck-empty and the "+ New session" label live in the terminal pane and are still shown; the group
  // list below is the hidden compatibility surface (features/cockpit/cockpit.css) that the shared shell
  // replaced. Rebuilding its rows from scratch on every activity tick — one provider SVG, three text
  // nodes and four buttons per session, for every session — is pure waste while it is not displayed.
  if (legacyListVisible()) renderLegacyList(liveSessions, prev, prevLabels);
  emptyEl.textContent = liveSessions.length > 0 ? '' : (prev.length > 0 ? tr('cockpit.empty_prev') : tr('cockpit.empty'));
  const newBtn = document.getElementById('ck-new-session') as HTMLButtonElement | null;
  if (newBtn) {
    newBtn.disabled = live.size === 0; // "+ New session" needs a project context (a live session)
    // Show WHICH project it targets (the selected session's repo) so it's clearly "another session here".
    const sel = selectedId ? live.get(selectedId) : null;
    const text = sel ? `${tr('cockpit.new_session')} · ${sel.session.name}` : tr('cockpit.new_session');
    const lbl = document.getElementById('ck-new-label'); if (lbl) lbl.textContent = text;
    newBtn.title = text;
  }
}

/** Is the pre-redesign session list on screen? It is hidden today, and this is the single question
 *  every legacy-list code path asks before doing DOM work for it. */
function legacyListVisible(): boolean {
  // Its own `display`, read once: what hides it is a stylesheet rule (features/cockpit/cockpit.css),
  // which does not change while the app runs. Asking for its boxes instead made the document lay
  // itself out on every list render — every activity change of every session.
  if (legacyListShown === null) {
    const list = document.getElementById('ck-list');
    legacyListShown = list !== null && getComputedStyle(list).display !== 'none';
  }
  return legacyListShown;
}
let legacyListShown: boolean | null = null;

function renderLegacyList(liveSessions: CockpitSession[], prev: PersistedSession[], prevLabels: string[]): void {
  const liveLive = [...live.values()];
  // Search matches what the list shows: folder name, branch, AND the custom (renamed) label.
  const customLabels = new Map(liveLive.map((l) => [l.session.id, l.customLabel ?? '']));
  const filtered = filterSessions(liveSessions, searchEl?.value ?? '', customLabels);
  groupsEl.replaceChildren();
  // Pinned sessions form a dedicated group, stable (label-sorted) so they don't move as activity
  // changes. Each row still shows its live activity indicator (a pinned session in attention keeps its
  // act-attention tint via row()'s className — the isPinned filter below already excludes it from
  // groupByActivity, so it's never shown twice). Not-yet-restored (previous) pinned entries render here
  // too, so a restart doesn't appear to lose pins.
  const prevPairs = prev.map((r, i) => ({ r, label: prevLabels[i] }));
  const prevPinned = prevPairs.filter((x) => x.r.pinned === true);
  const prevRest = prevPairs.filter((x) => x.r.pinned !== true);
  const isPinned = (s: CockpitSession): boolean => live.get(s.id)?.pinned ?? false;
  const pinned = filtered.filter(isPinned).sort((a, b) => (liveLabels.get(a.id) ?? a.name).localeCompare(liveLabels.get(b.id) ?? b.name));
  const renderPinnedGroup = () => {
    if (pinned.length + prevPinned.length === 0) return;
    const h = document.createElement('div'); h.className = 'ck-grp ck-grp-pinned';
    h.textContent = `📌 ${tr('cockpit.grp_pinned')} · ${pinned.length + prevPinned.length}`;
    groupsEl.appendChild(h);
    for (const s of pinned) groupsEl.appendChild(row(s));
    for (const x of prevPinned) groupsEl.appendChild(prevRow(x.r, x.label));
  };
  const renderActivityGroup = (g: { bucket: string; items: CockpitSession[] }) => {
    const h = document.createElement('div'); h.className = 'ck-grp';
    h.textContent = `${tr('cockpit.grp_' + g.bucket)} · ${g.items.length}`;
    groupsEl.appendChild(h);
    for (const s of g.items) groupsEl.appendChild(row(s));
  };
  // Urgency-first sidebar order: attention + working float ABOVE the pinned group (a session that needs
  // you is never buried under quiet pins), pinned anchors the middle, and the calmer turn/idle groups
  // sit below. Bucket membership is derived from `activity`, which is already a field in
  // cockpitListSignature — so this reordering needs no signature change (see the doc comment on
  // cockpitListSignature in cockpitModel.ts).
  const activityGroups = groupByActivity(filtered.filter((s) => !isPinned(s)));
  for (const g of activityGroups.filter((x) => x.bucket === 'attention' || x.bucket === 'working')) renderActivityGroup(g);
  renderPinnedGroup();
  for (const g of activityGroups.filter((x) => x.bucket !== 'attention' && x.bucket !== 'working')) renderActivityGroup(g);
  if (prevRest.length) {
    const h = document.createElement('div'); h.className = 'ck-grp ck-grp-prev';
    const label = document.createElement('span'); label.textContent = `${tr('cockpit.prev_sessions')} · ${prevRest.length}`;
    const allBtn = document.createElement('button'); allBtn.className = 'ck-restore-all'; allBtn.textContent = `↻ ${tr('cockpit.restore_all')}`; allBtn.title = tr('cockpit.restore_all');
    allBtn.addEventListener('click', () => void restoreAll());
    h.append(label, allBtn);
    groupsEl.appendChild(h);
    for (const x of prevRest) groupsEl.appendChild(prevRow(x.r, x.label));
  }
}

/** Long names are clamped to two lines (the sidebar stays 250px), so the COMPLETE name must stay
 *  reachable without resizing: expose it to assistive tech via aria-label and to sighted pointer AND
 *  keyboard users via a CSS tooltip. The tooltip is `position: fixed` (it must escape .ck-list's
 *  overflow), so its anchor is measured here and handed to CSS as custom properties. */
function applyFullName(nm: HTMLElement, fullName: string): void {
  nm.textContent = fullName;
  nm.tabIndex = 0;
  nm.dataset.fullName = fullName;
  nm.setAttribute('aria-label', fullName);
  const place = (): void => {
    const r = nm.getBoundingClientRect();
    nm.style.setProperty('--tt-x', `${Math.round(r.left)}px`);
    nm.style.setProperty('--tt-y', `${Math.round(r.bottom + 4)}px`);
  };
  nm.addEventListener('pointerenter', place);
  nm.addEventListener('focus', place);
}

function prevRow(r: PersistedSession, label: string): HTMLElement {
  const isPinned = r.pinned === true;
  const el = document.createElement('div'); el.className = `ck-row ck-row-prev${isPinned ? ' pinned' : ''}`;
  el.innerHTML = `<span class="ck-ind"><span class="ck-dot"></span></span><div class="ck-row-main"><div class="nm"></div><div class="mt"></div></div><span class="ck-prev-acts"></span>`;
  applyFullName(el.querySelector('.nm') as HTMLElement, label);
  // The provider is now shown as a mark in its own column, so the metadata line no longer repeats it.
  el.insertBefore(createProviderLogo(toAgentId(r.agentId) ?? 'claude'), el.querySelector('.ck-row-main'));
  // Say up front when this entry's conversation is gone: restoring it opens a FRESH session under the
  // same name, and finding that out only after the click reads as "my session lost its history".
  const gone = missingConversations.has(prevKey(r));
  el.querySelector('.mt')!.textContent = gone ? `⚠ ${tr('cockpit.prev_gone')}` : tr('cockpit.restore');
  el.querySelector('.mt')!.classList.toggle('gone', gone);
  el.title = gone ? tr('cockpit.prev_gone_tip') : tr('cockpit.restore');
  // Same 📌 affordance as live rows: a not-yet-restored entry can be (un)pinned without opening it.
  const pin = document.createElement('button'); pin.className = 'ck-pin'; pin.textContent = '📌'; pin.title = tr(isPinned ? 'cockpit.unpin' : 'cockpit.pin');
  pin.addEventListener('click', (e) => { e.stopPropagation(); togglePrevPin(r); });
  const forget = document.createElement('button'); forget.className = 'ck-forget'; forget.textContent = '✕'; forget.title = tr('cockpit.forget');
  forget.addEventListener('click', (e) => { e.stopPropagation(); forgetSession(r); });
  el.querySelector('.ck-prev-acts')!.append(pin, forget);
  el.addEventListener('click', () => void restoreSession(r));
  return el;
}

function row(s: CockpitSession): HTMLElement {
  const a: ActivityState = s.activity;
  const isPinned = live.get(s.id)?.pinned ?? false;
  const el = document.createElement('div');
  el.className = `ck-row act-${a}${s.id === selectedId ? ' sel' : ''}${isPinned ? ' pinned' : ''}`;
  const dirty = s.dirty > 0 ? ` ✎${s.dirty}` : '';
  // Line 1 = name + right-aligned context % (ck-ctx-col); line 2 (.mt) = branch/agent/model only — the
  // 🧠 context indicator moved up to line 1, so it's no longer appended to .mt.
  el.innerHTML = `<span class="ck-ind"></span><div class="ck-row-main"><div class="ck-line1"><span class="nm"></span><span class="ck-ctx-col"></span></div><div class="mt"></div><div class="sm"></div></div><span class="ck-row-acts"></span>`;
  el.insertBefore(createProviderLogo(s.agentId), el.querySelector('.ck-row-main'));
  const ind = el.querySelector('.ck-ind')!;
  if (a === 'working') ind.innerHTML = '<span class="ck-spin"></span>';
  else if (a === 'attention') ind.textContent = '❓';
  else ind.innerHTML = '<span class="ck-dot"></span>';
  const nm = el.querySelector('.nm') as HTMLElement;
  if (s.id === editingId && legacyListVisible()) {
    nm.replaceChildren(renameInput(s.id, live.get(s.id)?.customLabel ?? s.name));
  } else {
    applyFullName(nm, liveLabels.get(s.id) ?? s.name);
    nm.addEventListener('dblclick', (e) => { e.stopPropagation(); beginRename(s.id); }); // rename: double-click the name…
  }
  const rowModel = friendlyModel(live.get(s.id)?.meta?.model ?? null);
  const mt = el.querySelector('.mt') as HTMLElement;
  mt.textContent = `${s.branch ?? '-'}${dirty}${rowModel ? ` · ${rowModel}` : ''}`; // provider moved to its logo column
  // Per-session context % on line 1 (next to the name), tinted as it nears compaction — with many
  // concurrent sessions this answers "which one is about to compact" at a glance (the header shows it
  // only for the selected one).
  const rowCtx = contextPercent(live.get(s.id)?.meta?.contextTokens ?? 0, windowFor(live.get(s.id)?.meta));
  const ctxCol = el.querySelector('.ck-ctx-col') as HTMLElement;
  if (rowCtx !== null) {
    ctxCol.textContent = `🧠${rowCtx}%`;
    ctxCol.className = `ck-ctx-col sev-${contextSeverity(rowCtx)}`;
    ctxCol.title = tr('cockpit.context');
  }
  // Line 3 = what this session is actually working on, refreshed every turn. This is what keeps a
  // long-running session readable without renaming it by hand; the row clips it to one line and the
  // tooltip carries the full text.
  const summary = live.get(s.id)?.meta?.summary ?? '';
  const sm = el.querySelector('.sm') as HTMLElement;
  if (summary) {
    sm.textContent = summary;
    sm.title = `${tr('cockpit.summary')}: ${summary}`;
  } else {
    sm.remove(); // nothing to say yet — don't reserve the line
  }
  el.title = tr('cockpit.st_' + a);
  el.addEventListener('click', () => { if (editingId !== s.id) select(s.id); });
  const pin = document.createElement('button'); pin.className = 'ck-pin'; pin.textContent = '📌'; pin.title = tr(isPinned ? 'cockpit.unpin' : 'cockpit.pin'); // 📌 pins to the top group (hover-only unless pinned)
  pin.addEventListener('click', (e) => { e.stopPropagation(); togglePin(s.id); });
  const rename = document.createElement('button'); rename.className = 'ck-rename'; rename.textContent = '✎'; rename.title = tr('cockpit.rename'); // …or the ✎ on hover
  rename.addEventListener('click', (e) => { e.stopPropagation(); beginRename(s.id); });
  const close = document.createElement('button'); close.className = 'ck-close'; close.textContent = '✕'; close.title = tr('cockpit.close'); // ✕ closes the session (with confirm)
  close.addEventListener('click', (e) => { e.stopPropagation(); void requestClose(s.id); });
  el.querySelector('.ck-row-acts')!.append(pin, rename, close);
  return el;
}

/** Toggle a session's pin (top "고정" group); persist so it survives restart + update auto-restore. */
function togglePin(id: string): void {
  const l = live.get(id); if (!l) return;
  l.pinned = !l.pinned;
  persist(); renderList();
}

/** Toggle the pin of a not-yet-restored (previous) entry — pins must be manageable across a restart. */
function togglePrevPin(r: PersistedSession): void {
  r.pinned = r.pinned === true ? undefined : true;
  persist(); renderList();
}

/** OS toast for "this session needs you" — clicking it raises the window and jumps to the session. */
/** Record a status report from a session's agent, and show it at once if that session is on screen. */
function noteProgramStatus(term: Terminal, status: ProgramStatus): void {
  const l = [...live.values()].find((x) => x.term === term);
  if (!l) return;
  const prev = l.native?.status;
  const changed = !prev || prev.state !== status.state || prev.kind !== status.kind;
  l.native = { status, since: changed ? Date.now() : l.native!.since };
  if (l.session.id === selectedId) {
    const pill = headerEl?.querySelector<HTMLElement>('.ck-status-pill');
    if (pill) fillStatusPill(pill, l);
  }
  if (changed) tickActivity();
}

/** What the agent says it is doing, in the header — absent for a session that does not say. */
function fillStatusPill(pill: HTMLElement, l: Live): void {
  const n = l.native?.status;
  pill.hidden = !n || n.state === 'idle';
  if (!n || n.state === 'idle') return;
  const key = n.state === 'blocked' ? `cockpit.status_blocked_${n.kind ?? 'other'}` : `cockpit.status_${n.state}`;
  let text = tr(key);
  if (n.state === 'working' && n.progress !== null) text += ` ${n.progress}%`;
  pill.className = `ck-pill ck-status-pill st-${n.state}${n.kind ? ` kind-${n.kind}` : ''}`;
  const dot = document.createElement('span'); dot.className = 'ck-status-dot';
  const label = document.createElement('span'); label.className = 'ck-status-text'; label.textContent = text;
  pill.replaceChildren(dot, label);
  if (n.msg && n.state !== 'blocked') {
    const msg = document.createElement('span'); msg.className = 'ck-status-msg'; msg.textContent = n.msg;
    pill.appendChild(msg);
  }
  pill.title = [text, n.msg, tr('cockpit.status_source')].filter(Boolean).join('\n');
}

function notifyAttention(l: Live): void {
  const name = liveLabels.get(l.session.id) ?? l.customLabel ?? l.session.name;
  // When the agent said WHY it stopped, the notification says it too.
  const kind = l.native?.status.state === 'blocked' ? l.native.status.kind : null;
  const body = kind ? tr(`cockpit.notify_blocked_${kind}`) : tr('cockpit.notify_attention');
  try {
    const n = new Notification(name, { body, tag: `devdeck-attn-${l.session.id}` });
    n.onclick = () => {
      void window.devdeck.windowControls.show();
      const target = cockpitNavigationIdForRuntime([...live.values()].map(navigationIdentity), l.session.id);
      if (target) cockpitNavigationCallback?.(target);
    };
  } catch { /* notifications unavailable (rare) — the tray dot still alerts */ }
}

/** Shared-shell row actions route to the same state mutations the old cockpit list row buttons used.
 *  A LIVE session resolves to its tile (pin / rename / close); a not-yet-restored entry resolves to
 *  the persisted record (pin / forget). Renaming a live session needs its editor on screen, so it
 *  brings the cockpit forward first — the same navigation an attention notification click performs. */
export function manageCockpitSessionAction(id: string, action: ShellSessionAction): void {
  if (id.startsWith('bg:')) { if (action === 'close') void closeBackgroundAgents([id], true); return; }
  const current = [...live.values()].find((entry) => navigationIdForLive(entry) === id || legacyCockpitNavigationId(navigationIdentity(entry)) === id);
  if (current) {
    const sid = current.session.id;
    if (action === 'close') { void requestClose(sid); return; }
    if (action === 'rename') { cockpitNavigationCallback?.(navigationIdForLive(current)); beginRename(sid); return; }
    if (current.pinned !== (action === 'pin')) togglePin(sid);
    return;
  }
  const entry = restorable.find((item) => cockpitNavigationId(item) === id || legacyCockpitNavigationId(item) === id);
  if (!entry) return;
  if (action === 'forget') {
    // The one destructive row action with no question: it is a saved entry, not a running agent,
    // so it goes at once — with a way back, since the ⋯ menu puts it right under Pin.
    forgetSession(entry);
    undoToast(tr('cockpit.forgot', { name: entry.label ?? entry.name }), tr('shell.undo'), () => {
      if (restorable.includes(entry)) return;
      restorable = [entry, ...restorable];
      persist(); renderList();
    });
    return;
  }
  if (action === 'rename' || action === 'close') return; // no terminal to rename or close yet
  entry.pinned = action === 'pin' ? true : undefined;
  persist(); renderList();
}

/**
 * Close (or forget) every session the sidebar shows under one heading, asked about ONCE.
 *
 * Shutting down a dozen terminals one confirmation at a time is a chore people simply stop doing, so
 * sessions accumulate — and a deck holding fifty of them is a deck nobody can read. The groups are
 * already the units someone thinks in: everything idle, everything on that machine, everything saved.
 *
 * The confirmation names the group and the count, and it is the only one: answering it once for six
 * rows is the entire point. Saved entries are forgotten rather than closed — there is no terminal.
 */
export async function closeCockpitSessionGroup(group: ShellSessionGroup): Promise<void> {
  const ids = group.items.map((item) => item.id);
  if (!ids.length) return;
  const forgetting = group.kind === 'previous';
  const name = group.kind === 'remote' ? (group.machineLabel ?? '') : tr(GROUP_CONFIRM_LABELS[group.kind]);
  await closeRows(ids, {
    question: tr(forgetting ? 'shell.forget_group_confirm' : 'shell.close_group_confirm', { n: String(ids.length), name }),
    confirmLabel: tr(forgetting ? 'cockpit.forget' : 'cockpit.close'),
    log: `bulk ${forgetting ? 'forget' : 'close'} ${ids.length} in ${group.key}`,
  });
}

/**
 * Close (or forget) the sessions the person selected in the sidebar, asked about once.
 *
 * Groups close whole headings; this closes exactly what was picked — the Select button's checkboxes,
 * Ctrl+click and Shift+click in the sidebar — because "these six, but not that one" is how a deck
 * actually gets tidied.
 */
export async function closeCockpitSessions(ids: readonly string[]): Promise<boolean> {
  if (!ids.length) return false;
  // One picked row gets the single row's own question ("Close session 'x'?"), not "1 sessions".
  const one = ids.length === 1 ? cockpitNavigationItems().find((item) => item.id === ids[0]) : undefined;
  const question = !one ? tr('shell.close_selected_confirm', { n: String(ids.length) })
    : one.backgroundAgent ? tr('cockpit.bg_close_confirm', { name: one.label })
      : one.previous ? tr('shell.forget_group_confirm', { n: '1', name: one.label })
        : one.machineId && one.machineId !== LOCAL_MACHINE_ID ? tr('cockpit.close_confirm_remote', { name: one.label, machine: machineName(one.machineId) })
          : tr('cockpit.close_confirm', { name: one.label });
  return closeRows(ids, {
    question,
    confirmLabel: tr(one?.previous ? 'cockpit.forget' : 'cockpit.close'),
    log: `bulk close ${ids.length} selected`,
  });
}

/**
 * Close (or forget) a set of sidebar rows, asked about ONCE — and the question says what the set
 * holds: how many here, how many on which other PC (each of those stops an agent in front of
 * someone else), how many background, how many saved. When some of the tiles are attached to Claude
 * background sessions it also offers to end those, since closing only the tile leaves the session
 * running and its row straight back under "Background".
 *
 * The tiles go first, in one batch: with a dozen of them, re-selecting and re-rendering after each
 * one was a visible stall, so the pane settles once at the end. Background sessions go after the
 * tiles (their `claude attach` must be gone before `claude stop`), with their own progress.
 */
async function closeRows(ids: readonly string[], opts: { question: string; confirmLabel: string; log: string }): Promise<boolean> {
  const parts = describeBreakdown(closeBreakdown(cockpitNavigationItems(), ids), {
    local: (n) => tr('shell.close_breakdown_local', { n: String(n) }),
    remote: (n, machine) => tr('shell.close_breakdown_remote', { n: String(n), machine }),
    background: (n) => tr('shell.close_breakdown_background', { n: String(n) }),
    previous: (n) => tr('shell.close_breakdown_previous', { n: String(n) }),
  });
  const attached = attachedBackground(ids);
  const message = parts.length > 1 ? `${opts.question}\n${parts.join(' · ')}` : opts.question;
  const option = attached.length ? { label: tr('cockpit.close_also_background', { n: String(attached.length) }), checked: true } : undefined;
  const answer = await openConfirm(message, opts.confirmLabel, option);
  if (!answer.ok) return false;
  window.devdeck.logDiagnostic(opts.log, 'info', 'sidebar');
  const delivered: Promise<boolean>[] = [];
  closingMany = true;
  try {
    for (const id of ids) {
      if (id.startsWith('bg:')) continue;
      // Resolved per id at the moment it is acted on: the list was captured before the confirmation,
      // and a session can exit or be closed while the question is on screen.
      const current = [...live.values()].find((entry) => navigationIdForLive(entry) === id);
      if (current) { delivered.push(closeSession(current.session.id)); continue; }
      const entry = restorable.find((item) => cockpitNavigationId(item) === id);
      if (entry) restorable = restorable.filter((r) => r !== entry);
    }
  } finally {
    closingMany = false;
  }
  settleAfterBulkClose();
  persist();
  // Closes on other PCs answer later, and each refusal or owed close toasts: for a group of them,
  // one line instead of a stack.
  if (delivered.length > 2) {
    void collectToasts(() => Promise.allSettled(delivered), (messages) => tr('cockpit.bulk_notices', { first: messages[0], m: String(messages.length - 1) }));
  }
  const background = ids.filter((id) => id.startsWith('bg:'));
  if (answer.checked) for (const { machineId, agent } of attached) background.push(backgroundNavigationId(machineId, agent.id));
  void closeBackgroundAgents(background, false); // asked above, once
  return true;
}

/** What the bulk confirmation calls a group. Remote groups use the machine's name instead. */
const GROUP_CONFIRM_LABELS: Record<string, string> = {
  attention: 'shell.needs_you', working: 'shell.working', pinned: 'cockpit.grp_pinned',
  remote: 'shell.grp_remote', turn: 'cockpit.grp_turn', quiet: 'cockpit.grp_idle',
  previous: 'cockpit.prev_sessions', background: 'shell.grp_background',
};

export function restoreAllCockpitSessions(): void { void restoreAll(); }

function publishSessionSelection(liveSession: Live): void {
  const navigationId = navigationIdForLive(liveSession);
  for (const listener of sessionSelectionListeners) listener(navigationId);
}

function updateRailBadge(): void {
  const sessions = [...live.values()].map((l) => l.session);
  const attention = needsAttentionCount(sessions); // genuine agent questions only
  // In-app, attention is surfaced by the sidebar's own "needs you" group (and its collapsed pill) —
  // there is no separate cockpit rail item to badge since the shared shell replaced the icon rail.
  // Tray attention indicator: send both counts; the main process reddens the tray per the user's setting.
  const turn = sessions.filter((s) => s.activity === 'turn').length;
  window.devdeck.setTrayCounts({ attention, turn });
  // Idle-shutdown busy signal + record summary (only crosses IPC when the summary changes).
  reportShutdownActivity(
    sessions.filter((s) => s.activity === 'working').length,
    sessions.map((s) => ({ project: s.name, activity: s.activity })),
  );
}

/** Draw the tray icon + a red dot on a canvas and hand it to main for the attention alert (no extra asset/dep). */
function sendTrayAlertImage(): void {
  const img = new Image();
  img.onload = () => {
    const size = Math.max(img.width || 0, img.height || 0, 16);
    const c = document.createElement('canvas'); c.width = size; c.height = size;
    const ctx = c.getContext('2d'); if (!ctx) return;
    ctx.drawImage(img, 0, 0, size, size);
    const r = Math.round(size * 0.32);
    ctx.beginPath(); ctx.arc(size - r, size - r, r, 0, Math.PI * 2);
    ctx.fillStyle = '#f5453a'; ctx.fill();
    ctx.lineWidth = Math.max(1, size * 0.07); ctx.strokeStyle = '#0d0e12'; ctx.stroke();
    try { window.devdeck.setTrayAlertImage(c.toDataURL('image/png')); } catch { /* ignore */ }
  };
  img.src = './assets/tray.png';
}

function renderHeader(): void {
  if (!headerEl) return; // may be called (via setCockpitContextWindow) before mountCockpit wired the DOM
  headerEl.replaceChildren();
  const l = selectedId ? live.get(selectedId) : null;
  showImagesFor(l ? imageSourceFor(l) : null);
  showTimelineFor(l ? timelineSourceFor(l) : null);
  if (!l) return;
  const s = l.session;
  const title = document.createElement('span'); title.className = 'title';
  const fullName = liveLabels.get(s.id) ?? s.name;
  if (editingId === s.id) title.appendChild(renameInput(s.id, l.customLabel ?? s.name));
  else title.textContent = fullName;
  title.setAttribute('aria-label', fullName);
  title.title = tr('cockpit.rename');
  title.addEventListener('dblclick', () => beginRename(s.id)); // edits in the session's list row (single editor, survives re-render)
  const branch = document.createElement('span'); branch.className = 'ck-pill'; branch.textContent = `${s.branch ?? '-'}${s.dirty > 0 ? ` · ✎${s.dirty}` : ''}`;
  // Same mark component as the rows; the localized provider name rides along as alt/title, so identity
  // never depends on the logo's color alone.
  const ag = document.createElement('span'); ag.className = 'ck-pill ck-pill-provider';
  ag.append(createProviderLogo(s.agentId, 'ck-provider-logo sm'), providerName(s.agentId));
  const pills: HTMLElement[] = [title, branch, ag];
  const model = friendlyModel(l.meta?.model ?? null);
  if (model) { const mp = document.createElement('span'); mp.className = 'ck-pill'; mp.textContent = model; pills.push(mp); }
  const statusPill = document.createElement('span'); statusPill.className = 'ck-pill ck-status-pill';
  fillStatusPill(statusPill, l);
  pills.push(statusPill);
  const ctxPct = contextPercent(l.meta?.contextTokens ?? 0, windowFor(l.meta));
  if (ctxPct !== null) { const cp = document.createElement('span'); cp.className = 'ck-pill'; cp.append(createIcon('brain'), `${ctxPct}%`); cp.title = tr('cockpit.context'); pills.push(cp); }
  if (l.meta && l.meta.activeMs > 0) { const tp = document.createElement('span'); tp.className = 'ck-pill'; tp.append(createIcon('clock'), formatDuration(l.meta.activeMs)); pills.push(tp); }
  const sp = document.createElement('span'); sp.className = 'sp';
  const newSession = actBtn('plus', tr('cockpit.new_session'), () => void addSessionToCurrentProject());
  // Parallel work on the same project, each in its own git worktree — offered for a git project only.
  const workspace: HTMLElement[] = [];
  if (s.branch) {
    const b = actBtn('branch', tr('cockpit.worktree_new'), () => void addSessionInWorktree());
    b.classList.add('ck-wt-new');
    newDot(b, 'worktree-sessions');
    workspace.push(b);
  }
  if (WORKTREE_PATH_RE.test(s.projectPath)) {
    const wt = l.worktree;
    const pill = document.createElement('span'); pill.className = 'ck-pill ck-wt-pill';
    pill.append(createIcon('branch'), wt ? tr('cockpit.worktree_pill', { files: String(wt.files), commits: String(wt.commits) }) : tr('cockpit.worktree_pill_plain'));
    pill.title = [wt?.branch ?? '', tr('cockpit.worktree_pill_title')].filter(Boolean).join('\n');
    pills.push(pill);
    const clean = actBtn('trash', tr('cockpit.worktree_cleanup_button'), () => void cleanUpWorktree(s.id));
    clean.classList.add('ck-wt-clean');
    workspace.push(clean);
  }
  const pin = actBtn('pin', tr(l.pinned ? 'cockpit.unpin' : 'cockpit.pin'), () => togglePin(s.id));
  const rename = actBtn('edit', tr('cockpit.rename'), () => beginRename(s.id));
  const folder = actBtn('folder', tr('cockpit.open_folder'), () => {
    // The folder is on the machine running this terminal. Opening the local file manager at that path
    // would show either nothing or somebody else's work that happens to live there.
    const owner = live.get(s.id)?.machineId ?? LOCAL_MACHINE_ID;
    if (owner !== LOCAL_MACHINE_ID) { toast(tr('cockpit.remote_file_unavailable', { machine: machineName(owner) })); return; }
    void window.devdeck.openFolder(s.projectPath);
  });
  const restart = actBtn('restart', tr('cockpit.restart'), () => restartSession(s.id));
  const attach = actBtn('paperclip', tr(l.machineId === LOCAL_MACHINE_ID ? 'cockpit.attach' : 'cockpit.attach_remote'), () => pickAttachments(l.machineId, l.term));
  attach.classList.add('ck-attach-btn');
  // Documents are new only for a session on another PC; a local one always took any file.
  if (l.machineId !== LOCAL_MACHINE_ID) newDot(attach, 'remote-documents');
  // Quick replies: lit up when the session is waiting for the person, which is when they are for.
  const reply = actBtn('reply', tr('cockpit.quick_replies'), () => toggleQuickReplyMenu(reply, (text) => sendQuickReply(s.id, text)));
  reply.classList.add('ck-qr-btn');
  newDot(reply, 'quick-replies');
  reply.setAttribute('aria-haspopup', 'menu'); reply.setAttribute('aria-expanded', String(isQuickReplyMenuOpen()));
  reply.classList.toggle('ready', s.activity === 'turn' || s.activity === 'idle');
  const timeline: HTMLElement[] = [];
  if (s.agentId === 'claude') {
    const b = actBtn('timeline', tr(isTimelineOpen() ? 'cockpit.timeline_hide' : 'cockpit.timeline_show'), () => toggleTimeline());
    b.classList.add('ck-tl-toggle');
    newDot(b, 'timeline');
    b.classList.toggle('on', isTimelineOpen()); b.setAttribute('aria-pressed', String(isTimelineOpen()));
    timeline.push(b);
  }
  // The image strip's toggle, with how many images there are — and how many arrived unseen, which is
  // the reason to open it.
  const images: HTMLElement[] = [];
  if (s.agentId === 'claude') {
    const st = imageStripState();
    const b = actBtn('image', tr(st.open ? 'cockpit.images_hide' : 'cockpit.images_show'), () => toggleImageStrip());
    b.classList.add('ck-img-toggle');
    newDot(b, 'image-strip');
    b.classList.toggle('on', st.open); b.setAttribute('aria-pressed', String(st.open));
    if (st.total > 0) {
      const n = document.createElement('span'); n.className = `ck-img-count${st.unseen > 0 ? ' new' : ''}`;
      n.textContent = st.unseen > 0 ? `+${st.unseen}` : String(st.total);
      b.appendChild(n);
    }
    images.push(b);
  }
  const close = actBtn('close', tr('cockpit.close'), () => void requestClose(s.id));
  // The agent installed a newer version of itself and is waiting to be restarted. Claude Code's own
  // in-session `/restart` exists only on macOS and Linux; on Windows the way to the new version was to
  // /exit and start it again by hand. This is that, keeping the conversation.
  const update: HTMLElement[] = [];
  if (l.updateReady) {
    const b = document.createElement('button'); b.className = 'ck-pill ck-update';
    b.append(createIcon('restart'), tr(l.updateWhenIdle ? 'cockpit.update_queued' : 'cockpit.apply_update'));
    b.title = tr('cockpit.apply_update_title'); b.disabled = l.updateWhenIdle;
    b.addEventListener('click', () => applyAgentUpdate(s.id));
    update.push(b);
  }
  // Every Claude session here at once: stop them, run `claude update` with nothing holding the
  // executable, bring the same conversations back. Offered beside a single tile's update when there
  // are others to take along, and as the fix when the agent's own background update failed.
  const localClaude = localClaudeTiles().length;
  if (l.machineId === LOCAL_MACHINE_ID && s.agentId === 'claude' && (l.updateFailed || (l.updateReady && localClaude > 1))) {
    const b = document.createElement('button'); b.className = 'ck-pill ck-update';
    b.append(createIcon('restart'), claudeUpdateRunning ? tr('cockpit.update_all_running') : tr('cockpit.update_all', { count: String(localClaude) }));
    b.title = tr('cockpit.update_all_title'); b.disabled = claudeUpdateRunning;
    b.addEventListener('click', () => void updateAllClaude());
    update.push(b);
  }
  headerEl.append(...pills, sp, ...update, reply, ...timeline, ...images, attach, newSession, ...workspace, pin, rename, folder, restart, close);
}

/** "+ New session": spawn another, fresh conversation in the SAME project as the selected session. */
async function addSessionToCurrentProject(): Promise<void> {
  const l = selectedId ? live.get(selectedId) : null; if (!l) return;
  const s = l.session;
  // On the machine the selected session runs on — the same path here is a different project, if any.
  await createSession({ path: s.projectPath, name: s.name, staleLevel: s.staleLevel, branch: s.branch, dirty: s.dirty, mode: 'new', agentId: s.agentId, machineId: l.machineId });
}

function actBtn(icon: IconName, title: string, onClick: () => void): HTMLButtonElement {
  const b = document.createElement('button'); b.className = 'ck-act'; b.dataset.act = icon; /* how a harness finds a header button, whatever order they are in */ b.appendChild(createIcon(icon)); b.title = title; b.setAttribute('aria-label', title); b.addEventListener('click', onClick); return b;
}

/**
 * Restart ONE session: kill its process and bring the same conversation straight back.
 *
 * The conversation is named explicitly. Without a session id the open falls through to "continue",
 * which is the project's LATEST conversation — so restarting one of two sessions in the same project
 * could hand it the other one's history. Naming it makes this exactly the exit-then-resume people
 * were doing by hand, in one click.
 *
 * It asks first, because it kills a running agent. The ✕ beside it always has; this had not, and it
 * sits one button away.
 */
async function restartSession(id: string, ask = true): Promise<void> {
  const l = live.get(id); if (!l) return;
  const name = liveLabels.get(id) ?? l.session.name;
  if (ask && !(await confirmDialog(tr('cockpit.restart_confirm', { name }), tr('cockpit.restart')))) return;
  const still = live.get(id); if (!still) return; // closed while the question was up
  const plan = await planReopen(still);
  if (!plan) return; // closed or rebuilt while we asked
  // The old agent may still be flushing its transcript; resuming the same conversation on top of a
  // process that has not exited yet gives two writers one file.
  const exited = still.machineId === LOCAL_MACHINE_ID && still.session.status !== 'exited' ? waitForExit(id, 3_000) : Promise.resolve();
  closeSession(id);
  await exited;
  await reopen(plan);
}

interface ReopenPlan { p: OpenReq; entry: PersistedSession; tileId: string }

/** How to bring a tile's conversation back after its process is stopped — null if it went away meanwhile. */
async function planReopen(still: Live): Promise<ReopenPlan | null> {
  const id = still.session.id;
  // Carry the user-given label + pin into the re-created session — ⟳ must not silently reset them.
  // A tile that never learned its conversation id (Codex/Antigravity before drift settles) restarts
  // FRESH: "auto" without an id is "continue", the project's newest conversation, which may well be
  // another tile's — and the machine then hands back that tile, so this one simply disappeared.
  // And a conversation that was never written (nothing was ever typed, so the agent created no
  // transcript) cannot be resumed: `--resume` of it fails and the tile comes back as an error. It
  // starts fresh under the SAME id instead, as a restore does, so the tile keeps its identity.
  let resumable = !!still.openedSessionId;
  if (resumable) {
    try {
      const [exists] = await deckFor(still.machineId).cockpit.sessionsExist([{ projectPath: still.session.projectPath, sessionId: still.openedSessionId, agentId: still.session.agentId }]);
      resumable = exists !== false;
    } catch { /* could not ask: try the resume, as before */ }
    if (live.get(id) !== still) return null; // closed or rebuilt while we asked
  }
  const p: OpenReq = {
    path: still.session.projectPath, name: still.session.name, staleLevel: still.session.staleLevel,
    branch: still.session.branch, dirty: still.session.dirty, mode: resumable ? 'auto' : 'new', sessionId: still.openedSessionId,
    label: still.customLabel, pinned: still.pinned, agentId: still.session.agentId, machineId: still.machineId,
  };
  const entry: PersistedSession = {
    tileId: still.tileId, projectPath: p.path, name: p.name, sessionId: still.openedSessionId, agentId: p.agentId,
    label: still.customLabel, pinned: still.pinned || undefined, lastActiveMs: liveActivityAt(still),
    machineId: still.machineId === LOCAL_MACHINE_ID ? undefined : still.machineId,
  };
  return { p, entry, tileId: still.tileId };
}

/** A restart that cannot reopen (machine went away, path refused) must not cost the tile: it goes
 *  back to the saved list with its name and pin, one click from trying again. */
async function reopen(plan: ReopenPlan): Promise<boolean> {
  if (await createSession({ ...plan.p, tileId: plan.tileId })) return true;
  restorable = [plan.entry, ...restorable.filter((r) => r.tileId !== plan.entry.tileId)];
  persist(); renderList();
  return false;
}

function localClaudeTiles(): Live[] {
  return [...live.values()].filter((l) => l.machineId === LOCAL_MACHINE_ID && l.session.agentId === 'claude' && l.session.status !== 'exited');
}

let claudeUpdateRunning = false;
const UPDATE_WAIT_FOR_TURNS_MS = 15 * 60_000;

/**
 * Update Claude Code with every local Claude session stopped, then resume each conversation.
 *
 * On Windows the updater cannot replace claude.exe while any session runs it, so with a deck of
 * sessions open the background update fails forever. Turns in progress are waited out first — a
 * restart mid-turn throws that turn away.
 */
async function updateAllClaude(): Promise<void> {
  if (claudeUpdateRunning) return;
  const count = localClaudeTiles().length;
  if (!(await confirmDialog(tr('cockpit.update_all_confirm', { count: String(count) }), tr('cockpit.update_all', { count: String(count) })))) return;
  claudeUpdateRunning = true;
  // This takes over any single-tile update that was queued for the end of a turn.
  for (const l of live.values()) l.updateWhenIdle = false;
  renderHeader();
  try {
    // A turn in progress, or one waiting on the person at a permission prompt, is not killed.
    const busy = (): boolean => localClaudeTiles().some((l) => l.session.activity === 'working' || l.session.activity === 'attention');
    const deadline = Date.now() + UPDATE_WAIT_FOR_TURNS_MS;
    let told = false;
    while (busy() && Date.now() < deadline) {
      if (!told) { toast(tr('cockpit.update_all_waiting')); told = true; }
      await new Promise((r) => setTimeout(r, 1500));
    }
    if (busy()) { toast(tr('cockpit.update_all_gave_up')); return; }
    const tiles = localClaudeTiles();
    const plans: ReopenPlan[] = [];
    for (const l of tiles) { const plan = await planReopen(l); if (plan) plans.push(plan); }
    // Closing a tile forgets it. The update can take minutes, and a quit or crash in that window
    // must not lose every Claude tile's name, pin and conversation: they are saved as restorable
    // first, and each comes off the list again once it is back.
    const planned = new Set(plans.map((pl) => pl.entry.tileId));
    restorable = [...plans.map((pl) => pl.entry), ...restorable.filter((r) => !planned.has(r.tileId))];
    const exits = tiles.map((l) => waitForExit(l.session.id, 5_000));
    for (const l of tiles) closeSession(l.session.id);
    persist();
    await Promise.all(exits);
    toast(tr('cockpit.update_all_updating'));
    let result: { ok: boolean; output: string } = { ok: false, output: '' };
    try { result = await window.devdeck.cockpit.updateClaude(); } catch (err) { result = { ok: false, output: String(err) }; }
    const lastLine = result.output.split('\n').map((s) => s.trim()).filter(Boolean).pop() ?? '';
    toast(result.ok ? tr('cockpit.update_all_done', { detail: lastLine.slice(0, 160) }) : tr('cockpit.update_all_failed', { detail: lastLine.slice(0, 160) }));
    window.devdeck.logDiagnostic(`claude update ${result.ok ? 'ok' : 'failed'}: ${lastLine.slice(0, 200)}`, result.ok ? 'info' : 'warn', 'cockpit');
    // Every conversation comes back whether or not the update did: the sessions were stopped for it.
    for (const plan of plans) {
      if (await reopen(plan)) { restorable = restorable.filter((r) => r.tileId !== plan.entry.tileId); persist(); renderList(); }
      await settleAfterStart(plan.tileId);
    }
  } finally {
    claudeUpdateRunning = false; renderHeader();
  }
}

/** Restart onto the agent's newly installed version — now if it is between turns, else when the turn ends. */
function applyAgentUpdate(id: string): void {
  const l = live.get(id); if (!l) return;
  if (l.session.activity === 'working') {
    l.updateWhenIdle = true;
    toast(tr('cockpit.update_after_turn', { name: liveLabels.get(id) ?? l.session.name }));
    renderHeader();
    return;
  }
  void restartSession(id, false);
}

function waitForExit(id: string, timeoutMs: number): Promise<void> {
  return new Promise((resolve) => {
    // A set: a restart and an update can both be waiting on the same tile, and one finishing must
    // not take the other's waiter with it.
    const done = (): void => {
      clearTimeout(timer);
      const set = exitWaiters.get(id); set?.delete(done); if (set && set.size === 0) exitWaiters.delete(id);
      resolve();
    };
    const timer = setTimeout(done, timeoutMs);
    let set = exitWaiters.get(id); if (!set) { set = new Set(); exitWaiters.set(id, set); }
    set.add(done);
  });
}

/** Small in-app confirmation modal (a DOM overlay, NOT window.confirm). Resolves true on confirm. */
function confirmDialog(message: string, confirmLabel: string): Promise<boolean> {
  return openConfirm(message, confirmLabel).then((answer) => answer.ok);
}

/** The confirmation that is on screen, if any: a second question is never stacked on the first. */
let confirmOpen = false;

/**
 * The confirmation, with an optional checkbox for one more thing the action may do ("also end the
 * background session"), answered in the same breath. `checked` is the box's final state, false
 * when there was none.
 *
 * One at a time: a ⋯ menu that stayed open above the first question could ask a second, and one
 * Enter then answered both. While it is open, keyboard chords (the quick-open palette and the like)
 * are kept out of the app behind it, so focus cannot leave the question and a later Enter cannot
 * land on it from somewhere else.
 */
function openConfirm(message: string, confirmLabel: string, option?: { label: string; checked: boolean }): Promise<{ ok: boolean; checked: boolean }> {
  if (confirmOpen) return Promise.resolve({ ok: false, checked: false });
  confirmOpen = true;
  // The keyboard goes back where it was (the row, the bar's Close, the ⋯ item): after Cancel, a
  // second Delete or Enter should act on the same thing, not on nothing.
  const before = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  return new Promise((resolve) => {
    const overlay = document.createElement('div'); overlay.className = 'ck-confirm-overlay';
    const panel = document.createElement('div'); panel.className = 'ck-confirm';
    // Announced as a dialog, like every other overlay in the app — this was the one that was not, and
    // it is the one gating a destructive action. Without it a screen reader reads the question as
    // stray text over the terminal, with no indication that the app is waiting on an answer.
    panel.setAttribute('role', 'dialog'); panel.setAttribute('aria-modal', 'true'); panel.setAttribute('aria-label', message);
    const msg = document.createElement('div'); msg.className = 'ck-confirm-msg'; msg.textContent = message;
    let box: HTMLInputElement | null = null;
    const extra: HTMLElement[] = [];
    if (option) {
      const label = document.createElement('label'); label.className = 'ck-confirm-option';
      box = document.createElement('input'); box.type = 'checkbox'; box.checked = option.checked;
      label.append(box, document.createTextNode(option.label));
      extra.push(label);
    }
    const acts = document.createElement('div'); acts.className = 'ck-confirm-acts';
    const cancel = document.createElement('button'); cancel.className = 'ck-confirm-cancel'; cancel.textContent = tr('cockpit.cancel');
    const ok = document.createElement('button'); ok.className = 'ck-confirm-ok'; ok.textContent = confirmLabel;
    const stops: HTMLElement[] = [...(box ? [box] : []), cancel, ok];
    const done = (v: boolean) => {
      document.removeEventListener('keydown', onKey, true);
      overlay.remove(); confirmOpen = false;
      if (before?.isConnected && !before.closest('.hidden')) before.focus();
      resolve({ ok: v, checked: v && box ? box.checked : false });
    };
    const onKey = (e: KeyboardEvent) => {
      // Tab stays inside the question: the terminal behind this is focusable, and tabbing into it
      // leaves the question open with the caret somewhere that will answer it by accident.
      if (e.key === 'Tab') {
        e.preventDefault(); e.stopPropagation();
        const at = stops.indexOf(document.activeElement as HTMLElement);
        stops[(at + (e.shiftKey ? -1 : 1) + stops.length) % stops.length].focus();
        return;
      }
      // A chord (Ctrl+Shift+P…) would move focus behind the question; nothing else is listening.
      if (e.ctrlKey || e.metaKey || e.altKey) { e.stopPropagation(); return; }
      if (e.key !== 'Escape' && e.key !== 'Enter') return;
      e.preventDefault(); e.stopPropagation(); // keep Esc/Enter inside the dialog (don't leak to terminal/rename)
      // A key held down from before the question appeared (auto-repeat) is not an answer to it.
      if (e.repeat) return;
      // Enter presses the FOCUSED button, and only one inside this question. Confirming regardless
      // meant tabbing to Cancel and pressing Enter closed (or restarted) the sessions anyway.
      if (e.key === 'Enter' && !panel.contains(document.activeElement)) { ok.focus(); return; }
      if (e.key === 'Enter' && document.activeElement === box) { box!.checked = !box!.checked; return; }
      done(e.key === 'Enter' && document.activeElement !== cancel);
    };
    cancel.addEventListener('click', () => done(false));
    ok.addEventListener('click', () => done(true));
    overlay.addEventListener('mousedown', (e) => { if (e.target === overlay) done(false); });
    document.addEventListener('keydown', onKey, true);
    acts.append(cancel, ok); panel.append(msg, ...extra, acts); overlay.append(panel);
    document.body.appendChild(overlay);
    ok.focus();
  });
}

/** User-facing close (row ✕ / header ✕): confirm first, like restartSession. */
async function requestClose(id: string): Promise<void> {
  const l = live.get(id); if (!l) return;
  const name = liveLabels.get(id) ?? l.session.name;
  // On a remote tile the agent being stopped is on the other machine — possibly in front of someone.
  const question = l.machineId === LOCAL_MACHINE_ID
    ? tr('cockpit.close_confirm', { name })
    : tr('cockpit.close_confirm_remote', { name, machine: machineName(l.machineId) });
  // A tile attached to one of Claude's background sessions: closing it alone leaves the session
  // running, and its row comes straight back under "Background" — so the question offers both.
  const attached = attachedBackground([navigationIdForLive(l)]);
  const answer = await openConfirm(question, tr('cockpit.close'), attached.length ? { label: tr('cockpit.close_also_background_one'), checked: true } : undefined);
  if (!answer.ok || !live.has(id)) return;
  closeSession(id);
  if (answer.checked) void closeBackgroundAgents(attached.map(({ machineId, agent }) => backgroundNavigationId(machineId, agent.id)), false);
}

/** Close a tile. Resolves once the machine running it has answered — at once for this PC. */
function closeSession(id: string): Promise<boolean> {
  const l = live.get(id); if (!l) return Promise.resolve(false);
  // Remembered BEFORE anything is sent: the machine's next announcement can be one it made before it
  // processed this close, and it must not bring the tile straight back (see CloseTombstones).
  closedTiles.add(l.machineId, id);
  let delivered: Promise<boolean>;
  if (l.machineId === LOCAL_MACHINE_ID) { window.devdeck.cockpit.close(id); delivered = Promise.resolve(true); }
  else delivered = deliverClose(l.machineId, id, liveLabels.get(id) ?? l.customLabel ?? l.session.name);
  removeTile(l);
  if (!closingMany) persist(); // close = forget (the closed session drops out of persistence); a batch persists once
  return delivered;
}

/** Set while a bulk close takes tiles down: the pane settles once afterwards, not after each one. */
let closingMany = false;

/**
 * Take a tile off the screen and out of `live`, and hand the selection to the session that was
 * looked at most recently — not to whichever happened to be opened first.
 */
function removeTile(l: Live): void {
  const id = l.session.id;
  l.term.dispose(); l.el.remove(); live.delete(id); updateRailBadge();
  if (closingMany) { if (selectedId === id) selectedId = null; return; } // settleAfterBulkClose does the rest, once
  if (selectedId === id) {
    const next = [...live.values()].sort((a, b) => b.lastSelectedAt - a.lastSelectedAt)[0]?.session.id ?? null;
    selectedId = null;
    if (next) select(next);
    else { hideAllTerminals(); setActiveUsageProvider(null); renderAll(); mainEl.classList.toggle('has-session', false); } // no session → footer goes back to the cross-provider max
  } else renderList();
}

/** After a batch of removeTile calls: select what is left (most recently looked at), or show the empty pane. */
function settleAfterBulkClose(): void {
  if (selectedId !== null) { renderList(); return; }
  const next = [...live.values()].sort((a, b) => b.lastSelectedAt - a.lastSelectedAt)[0]?.session.id ?? null;
  if (next) select(next);
  else { hideAllTerminals(); setActiveUsageProvider(null); renderAll(); mainEl.classList.toggle('has-session', false); }
}

/** Closes owed to a machine that could not be reached when they were pressed. */
const owedCloseNames = new Map<string, string>();

/**
 * Owed closes outlive this app. Kept only in memory, quitting DevDeck before the other machine came
 * back forgot them: the session went on running there and was adopted straight back on the next
 * connect. Per-viewer state, so the browser storage of this window is the right place for it.
 */
const OWED_CLOSES_KEY = 'devdeck.owedCloses';
function saveOwedCloses(): void {
  try {
    const owed = closedTiles.allPending().map((p) => ({ ...p, name: owedCloseNames.get(p.id) ?? '' }));
    if (owed.length) localStorage.setItem(OWED_CLOSES_KEY, JSON.stringify(owed)); else localStorage.removeItem(OWED_CLOSES_KEY);
  } catch { /* storage unavailable: the close is still owed for this run */ }
}
function loadOwedCloses(): void {
  try {
    const raw = JSON.parse(localStorage.getItem(OWED_CLOSES_KEY) ?? '[]') as unknown;
    if (!Array.isArray(raw)) return;
    for (const item of raw.slice(0, 200)) {
      if (!item || typeof item.machineId !== 'string' || typeof item.id !== 'string' || item.machineId === LOCAL_MACHINE_ID) continue;
      closedTiles.add(item.machineId, item.id, true);
      if (typeof item.name === 'string' && item.name) owedCloseNames.set(item.id, item.name);
    }
  } catch { /* unreadable: nothing owed */ }
}

/**
 * Ask the machine running a remote tile to close it, and act on the answer.
 *
 * Unreachable: the close is kept and sent the moment the machine is back, and until then the session
 * stays suppressed here — it is still running there. Refused (this device may not drive that
 * machine's sessions): the tile comes back and the person is told, rather than watching it vanish
 * while the agent carries on.
 */
async function deliverClose(machineId: string, id: string, name: string): Promise<boolean> {
  let result: import('../shared/types').CloseResult;
  try { result = await window.devdeck.cockpit.closeSession(id); } catch (err) { result = { ok: false, reason: 'error', error: String(err) }; }
  window.devdeck.logDiagnostic(`close ${id.slice(-24)} on ${machineName(machineId)}: ${result.ok ? 'ok' : result.reason}`, result.ok ? 'info' : 'warn', 'link');
  if (result.ok) { closedTiles.settle(machineId, id); owedCloseNames.delete(id); saveOwedCloses(); return true; }
  if (result.reason === 'offline') {
    closedTiles.markPending(machineId, id);
    if (!owedCloseNames.has(id)) toast(tr('cockpit.close_pending', { name, machine: machineName(machineId) }));
    owedCloseNames.set(id, name);
    saveOwedCloses();
    return false;
  }
  closedTiles.remove(machineId, id);
  owedCloseNames.delete(id);
  saveOwedCloses();
  toast(result.reason === 'denied'
    ? tr('cockpit.close_denied', { name, machine: machineName(machineId) })
    : tr('cockpit.close_failed', { name, machine: machineName(machineId) }));
  // It is still running there; show it again rather than leave it invisible and alive.
  void pullMachineSessions(machineId);
  return false;
}

async function deliverPendingCloses(machineId: string): Promise<void> {
  for (const id of closedTiles.pending(machineId)) await deliverClose(machineId, id, owedCloseNames.get(id) ?? id);
}

// Restores in flight, keyed by project + saved id. A "Previous" row stays clickable for as long as
// the PTY takes to spawn, so a second click would restore the SAME entry twice — once as a duplicate
// tile, and now that an unopenable conversation comes back fresh, as an empty one.
const restoring = new Set<string>();

/**
 * The live tile already holding a saved entry's conversation on its machine, if any. Typically an
 * adoption that landed while the entry waited its turn in a restore loop: the machine announced the
 * terminal, syncMachineSessions built a tile for it. The restore is then already DONE — opening anything
 * now would be a second conversation under the same name on that machine (which is how two consecutive
 * updates took the paired machine from 7 to 29 running sessions).
 */
function liveTileHolding(entry: PersistedSession): Live | undefined {
  if (!entry.sessionId) return undefined;
  return [...live.values()].find((l) => l.openedSessionId === entry.sessionId && l.session.status !== 'exited'
    && sameScope({ machineId: l.machineId, projectPath: l.session.projectPath, agentId: l.session.agentId }, entry));
}

/** Bring a previous session back to life via its resume command — under the SAME provider it was
 *  opened with, whatever the globally selected agent is now (a Claude conversation must never be
 *  handed to `codex`). Unrecognized legacy ids fall back to the active agent, as they always did. */
async function restoreSession(entry: PersistedSession): Promise<void> {
  const key = persistedSessionKey(entry);
  if (restoring.has(key)) return;
  restoring.add(key);
  restorable = restorable.filter((r) => r !== entry);
  try {
    const owner = toAgentId(entry.agentId) ?? await window.devdeck.getAgent();
    // Reopen the tile's OWN conversation, or — when it is gone from disk / already open elsewhere —
    // a FRESH one under the same name. Never a substitute: this tile carries the user's own label and
    // pin, and handing it someone else's conversation is what made a renamed tile come back showing
    // unrelated work (and silently ate the entry that really owned that conversation).
    // A saved entry names a project by PATH, and the same path exists on both machines — so the
    // conversation list has to come from the machine the tile actually ran on. Reading it locally
    // would resolve the tile against unrelated work that happens to live at the same path.
    const machineId = entry.machineId ?? LOCAL_MACHINE_ID;
    const where = machineId === LOCAL_MACHINE_ID ? 'this pc' : machineName(machineId);
    // Already a live tile here (adopted from its machine's announcement while this entry waited its
    // turn): the restore is done. The entry is consumed — its pin carries over — and nothing starts.
    // Checked again below after each await, because that adoption can land at any of them.
    const merged = (held: Live, when: string): void => {
      if (entry.pinned && !held.pinned) held.pinned = true;
      persist(); renderList();
      window.devdeck.logDiagnostic(`restore ${entry.label || entry.name} on ${where}: saved=${entry.sessionId} -> already open here as ${held.session.id} (${when}); nothing started`, 'info', 'restore');
    };
    const heldNow = liveTileHolding(entry);
    if (heldNow) { merged(heldNow, 'before asking'); return; }
    if (machineId !== LOCAL_MACHINE_ID && machineState(machineId) !== 'connected') {
      // Its machine is not reachable. Leave the entry saved and say so, rather than opening a local
      // terminal in a path that means something different here.
      toast(tr('cockpit.restore_machine_offline', { name: entry.label || entry.name, machine: machineName(machineId) }));
      throw new Error('machine offline');
    }
    // "Could not ask" is not "there is nothing there". A remote call that times out or lands while
    // the link is dropping used to come back as an empty list, which reads as "this tile's
    // conversation is gone" — and the answer to that is to start a session, on a machine that is
    // evidently already struggling. Leave the entry saved and say so, exactly as when the machine is
    // known to be offline; a restore is one click away once it answers again.
    // Before opening ANYTHING on another machine, ask what it is already running. Its own tile for
    // this conversation is usually right there — a machine restores its sessions on launch just as
    // this one does — and it must be adopted, not opened again: opening put a second terminal for the
    // same conversation in front of the person at that machine, once per saved entry, per launch.
    if (machineId !== LOCAL_MACHINE_ID && entry.sessionId) {
      let running: RunningSession[] = [];
      try { running = await window.devdeck.machine(machineId).cockpit.liveSessions(); } catch { running = []; }
      const theirs = running.find((s) => s.sessionId === entry.sessionId && sameScope({ ...s, machineId }, entry) && !live.has(s.id));
      if (theirs) {
        const ok = await createSession({
          path: theirs.projectPath, name: entry.name, staleLevel: 'neutral', branch: null, dirty: 0,
          tileId: entry.tileId, sessionId: theirs.sessionId, mode: 'auto', label: theirs.label ?? null, instanceId: theirs.instanceId, labelRevision: theirs.labelRevision,
          pinned: entry.pinned, agentId: toAgentId(theirs.agentId) ?? owner, machineId, adoptId: theirs.id,
        });
        window.devdeck.logDiagnostic(`restore ${entry.label || entry.name} on ${machineName(machineId)}: saved=${entry.sessionId} -> adopt ${theirs.id} (already running there) ok=${ok}`, 'info', 'restore');
        if (ok) return;
      }
    }
    let ids: string[];
    try {
      ids = await deckFor(machineId).cockpit.sessionIds(entry.projectPath, owner);
    } catch {
      toast(tr('cockpit.restore_machine_offline', { name: entry.label || entry.name, machine: machineName(machineId) }));
      throw new Error('could not read the conversation list');
    }
    // Last look before anything starts: the awaits above are where an adoption lands.
    const heldMeanwhile = liveTileHolding(entry);
    if (heldMeanwhile) { merged(heldMeanwhile, 'while asking'); return; }
    const liveIds = new Set(liveSessionsForPersist().filter(l => sameScope(l, entry)).map(l => l.sessionId).filter((x): x is string => !!x));
    // Conversations the other not-yet-restored entries are waiting for — an id-less entry must not
    // take one of those out from under them.
    const reserved = new Set(restorable.filter(r => sameScope(r, entry)).map((r) => r.sessionId).filter((x): x is string => !!x));
    const target = resolveRestoreTarget(entry, ids, liveIds, reserved);
    const ok = await createSession({ path: entry.projectPath, name: entry.name, staleLevel: 'neutral', branch: null, dirty: 0, tileId: entry.tileId, sessionId: target.sessionId, mode: target.fresh ? 'new' : 'auto', label: entry.label ?? null, pinned: entry.pinned, agentId: owner, machineId });
    // The decision, on the record. A restore that opens the wrong thing — or opens anything at all
    // when it should not have — is invisible from the outside, and reading it back off a machine
    // nobody is sitting at was impossible until this line.
    window.devdeck.logDiagnostic(
      `restore ${entry.label || entry.name} on ${where}: `
      + `saved=${entry.sessionId ?? '-'} onDisk=${ids.length} -> ${target.fresh ? 'fresh' : 'resume'} ${target.sessionId ?? '(new id)'} ok=${ok}`,
      'info', 'restore',
    );
    if (ok) {
      // Say why the tile is empty — whether its conversation was deleted or was never recorded.
      // Silence here would read as "my session lost its history".
      if (target.fresh) toast(tr('cockpit.restore_gone', { name: entry.label || entry.name }));
      return;
    }
  } catch { /* fall through to re-list the entry */ } finally {
    restoring.delete(key);
  }
  // A failed restore must NOT silently drop the entry (it was removed above so a success doesn't
  // duplicate) — put it back so the user can retry, and persist so a quit doesn't lose it either.
  restorable = [entry, ...restorable];
  persist(); renderList();
}

/** Rename drafts never count as committed metadata. Only an owner ACK or announcement can change the title. */
function beginRename(id: string): void {
  if (renameDraft?.pending) return;
  const l = live.get(id); if (!l) return;
  renameDraft = { id, value: l.customLabel ?? l.session.name, version: l.labelVersion ? { ...l.labelVersion } : null, pending: false, error: null };
  editingId = id; renderList(); renderHeader();
}
function cancelRename(): void {
  if (renameDraft?.pending) return;
  editingId = null; renameDraft = null; renderList(); renderHeader();
}
async function commitRename(id: string, value: string): Promise<void> {
  const draft = renameDraft, l = live.get(id);
  if (!draft || draft.id !== id || draft.pending || !l) return;
  draft.value = value;
  if (!draft.version) { draft.error = tr('cockpit.rename_update'); renderHeader(); return; }
  draft.pending = true; draft.error = null; renderHeader();
  try {
    const result = await window.devdeck.cockpit.renameSession(id, normalizeSessionLabel(value), draft.version);
    if (live.get(id) !== l || renameDraft !== draft) return;
    if ('snapshot' in result) syncAdoptedLabel(l.machineId, id, result.snapshot.label, result.snapshot);
    if (!result.ok) {
      draft.version = l.labelVersion ? { ...l.labelVersion } : null;
      draft.error = tr(result.reason === 'conflict' ? 'cockpit.rename_conflict' : 'cockpit.rename_missing');
      return;
    }
    editingId = null; renameDraft = null; persist();
  } catch (error) {
    if (renameDraft === draft) draft.error = tr('cockpit.rename_failed');
    reportSaveError(error);
    // A timeout is an unknown outcome, not permission to silently retry a metadata write.
    void pullMachineSessions(l.machineId);
  } finally {
    draft.pending = false;
    renderList(); renderHeader();
  }
}
function renameInput(id: string, current: string): HTMLElement {
  const draft = renameDraft;
  const wrap = document.createElement('span'); wrap.className = 'ck-rename-editor';
  const input = document.createElement('input');
  input.type = 'text'; input.className = 'ck-rename-input'; input.value = draft?.id === id ? draft.value : current; input.maxLength = 60;
  input.disabled = !!draft?.pending; input.setAttribute('aria-label', tr('cockpit.rename'));
  input.addEventListener('input', () => { if (renameDraft === draft && draft) draft.value = input.value; });
  const status = document.createElement('span'); status.className = 'ck-rename-status'; status.setAttribute('role', 'status');
  status.textContent = draft?.pending ? tr('common.saving') : draft?.error ?? tr('cockpit.rename_hint');
  if (draft?.error) input.setAttribute('aria-invalid', 'true');
  wrap.append(input, status);
  const stop = (e: Event) => e.stopPropagation();
  wrap.addEventListener('click', stop); wrap.addEventListener('dblclick', stop);
  let done = false;
  const finish = (commit: boolean) => {
    if (done || draft?.pending || renameDraft !== draft) return;
    done = true; if (commit) void commitRename(id, input.value); else cancelRename();
  };
  input.addEventListener('keydown', (e) => {
    e.stopPropagation();
    if (e.key === 'Enter') { e.preventDefault(); finish(true); }
    else if (e.key === 'Escape') { e.preventDefault(); finish(false); }
  });
  // UI reconciliation can blur an input. A blur is not consent to overwrite another device.
  const save = document.createElement('button'); save.type = 'button'; save.className = 'chip';
  save.textContent = tr('cockpit.rename_save'); save.disabled = !!draft?.pending;
  save.addEventListener('click', () => finish(true));
  const cancel = document.createElement('button'); cancel.type = 'button'; cancel.className = 'chip';
  cancel.textContent = tr('cockpit.rename_cancel'); cancel.disabled = !!draft?.pending;
  cancel.addEventListener('click', () => finish(false));
  const actions = document.createElement('span'); actions.className = 'ck-rename-actions'; actions.append(save, cancel); wrap.append(actions);
  requestAnimationFrame(() => { if (!input.disabled && input.isConnected) { input.focus(); input.select(); } });
  return wrap;
}

async function restoreAll(): Promise<void> {
  // Ten saved entries for a PC that is offline toasted ten times; one line says it once.
  await collectToasts(() => restoreInTurn([...restorable]), (messages) => tr('cockpit.bulk_notices', { first: messages[0], m: String(messages.length - 1) }));
}

function forgetSession(entry: PersistedSession): void {
  restorable = restorable.filter((r) => r !== entry);
  persist();
  renderList();
}
