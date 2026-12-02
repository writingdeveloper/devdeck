<div align="center">

<img src="build/icon.png" width="104" alt="DevDeck logo" />

# DevDeck

**One workspace for your repositories and coding-agent sessions.**

See what needs attention, resume the right conversation, and work on a paired PC without screen sharing.

![License](https://img.shields.io/badge/license-MIT-blue)
![Platform](https://img.shields.io/badge/platform-Windows%20%7C%20Linux-0078D6)
![CI](https://github.com/writingdeveloper/devdeck/actions/workflows/ci.yml/badge.svg)

[Install](#install) · [First session](#first-session) · [Across machines](#working-across-machines) · [Troubleshooting](#troubleshooting) · [Documentation](docs/README.md)

</div>

> **1.50.3** fixes a regression in 1.50.2: closing a session no longer ended what the agent had started hidden or detached. It is also the first release without a macOS build. [Release notes](docs/releases/1.50.3.md).
>
> **1.50.2** ends a rare crash or hang when the app quits (two terminals ending in the same instant), with the terminal library's own fix. [Release notes](docs/releases/1.50.2.md).
>
> **1.50.1** fixes links that Claude prints (artifact pages, pull requests) not opening: a click raised a question and then nothing happened. [Release notes](docs/releases/1.50.1.md).
>
> **1.50.0** makes a deck of many sessions smoother still — a tile that is off screen now knows it without asking the document (20 sessions scrolling at once: 13 frames over 50 ms became none) — and moves to Electron 45. [Release notes](docs/releases/1.50.0.md).
>
> **1.49.1** fixes the whole window stuttering — single frames of 5 to 16 seconds — while sessions you are not looking at print: a hidden terminal was redrawn in full for every line that scrolled it, measuring every cell each time, so the cost grew with the number of sessions working out of sight. A tile that is not on screen now draws nothing ([release notes](docs/releases/1.49.1.md)). 1.49.0 closes several sessions at once — a Select button above the sidebar's session groups (and Select… in every row's ⋯ menu) turns on a selection mode with checkboxes on rows and group headings; local, remote, background and saved rows close after one question that says what is on which PC, a tile attached to a Claude background session can end the session too, and the Background listing no longer starts a Claude Code process when its job records have not changed. Also fixes from a review of the sidebar and close flows: a confirmation that an unrelated Enter could answer, a row's ⋯ menu clipped on short lists, keyboard focus lost when rows reorder, Undo for forgetting a saved entry, one notice instead of a stack for bulk flows ([release notes](docs/releases/1.49.0.md)). 1.48.0 makes DevDeck lighter at rest — a quiet terminal is no longer re-scanned every second, the process listing that detects a tile's agent runs only after that tile printed something, git is re-read every two minutes for tiles you are not looking at, and the background-session listing slows to a minute when the group is empty and two when the window is not focused ([release notes](docs/releases/1.48.0.md)). 1.47.1 makes closing a Claude Code background session from the sidebar work when Claude Code's background service is not running — DevDeck starts it as Claude Code does and tries again, and a failure names the PC the command has to run on ([release notes](docs/releases/1.47.1.md)). 1.47.0 moves to Electron 44 (Chromium 152, Node.js 24); macOS 13 or later is now required, and screenshot paste / image copy use Electron's new clipboard API ([release notes](docs/releases/1.47.0.md)). 1.46.0 lets you close Claude Code's background sessions from the sidebar — the row's ⋯ menu or the group's bulk close runs `claude stop` and `claude rm` for you, so a finished or failed session no longer sits in the Background group forever; its conversation is kept ([release notes](docs/releases/1.46.0.md)). 1.45.2 stops an update from doubling the sessions on a paired PC — the relaunch no longer restores remote tiles itself, it adopts them from that PC, and no restore starts a second conversation for one that is already open here ([release notes](docs/releases/1.45.2.md)). 1.45.1 stops offering Claude background sessions whose folder was deleted, and says so plainly when a session's folder is gone ([release notes](docs/releases/1.45.1.md)). 1.45.0 sends any file to a session on another PC — any kind, up to 4 GB, in pieces with its progress shown ([release notes](docs/releases/1.45.0.md)). 1.44.1 fixes the "Assertion failed: remove_pty_baton" dialog (and the occasional hang or crash) when quitting or running Update all with several sessions open ([release notes](docs/releases/1.44.1.md)). 1.44.0 lists Claude Code's own background sessions (`claude --bg`, the agent view) in the sidebar, marks the ones waiting for you, and opens one in a tile by attaching to it ([release notes](docs/releases/1.44.0.md)). 1.43.0 runs parallel sessions in separate workspaces — each in its own git worktree and branch, so two agents never edit the same files — with its changes in the header and a clean-up that warns before unmerged work is lost ([release notes](docs/releases/1.43.0.md)). 1.42.0 shows what changed — a What's new window after each update, with Show me, and NEW dots on new buttons until you try them — and, as an experimental setting on Windows, lets Claude Code report its own state (working, needs approval, asking, done) instead of DevDeck reading the screen ([release notes](docs/releases/1.42.0.md)). 1.41.0 adds quick replies (one click or Ctrl+Shift+1…9 for the phrases you keep typing), a session timeline of your prompts with their times, replies and images, red boxes and arrows drawn on a screenshot and sent straight back to the session, and text, log and PDF attachments for sessions on another PC ([release notes](docs/releases/1.41.0.md)). 1.40.0 ties each screenshot to the terminal row it appeared on — hover a highlighted `[Image]` for a thumbnail, click for the full view, and jump from the viewer back to the row — says what led to each image, previews new screenshots, copies images, and adds Ctrl+↑/↓ between your prompts ([release notes](docs/releases/1.40.0.md)). 1.39.0 shows the screenshots and images a Claude session worked with — Claude Desktop shows them inline; DevDeck puts them in a strip beside the terminal, also for sessions on another PC — adds 📎 / drag-and-drop attachments (images travel to a remote PC), **Update all** for Claude Code on Windows, staggered session restores that no longer stall a PC, and ends the daily false "Login expired" ([release notes](docs/releases/1.39.0.md)). 1.38.0 made closing a session reliable across paired PCs ([notes](docs/releases/1.38.0.md)). See [the maintenance review](docs/quality-review-2026-09-08.md) and [session synchronization review](docs/session-sync-review-2026-09-08.md).

<div align="center">
<img src="docs/screenshots/projects.png" width="820" alt="DevDeck project overview with repository and session navigation" />
</div>

*Screenshots illustrate previously captured builds; they are not acceptance evidence for every current dialog.*

## What it does

DevDeck is a local-first desktop command center for **Claude Code, Codex, and Antigravity**. It does not replace those tools or include their subscriptions.

| Need | DevDeck provides |
| --- | --- |
| Find work that needs attention | Shared sidebar for working/waiting sessions; Quick Open with `Ctrl+Shift+P`; recent projects |
| Resume without losing context | Provider-aware Open, existing terminal focus, previous-session restore, local Project Memory |
| See what the agent looked at | Image strip of a Claude session's screenshots, pasted images and written image files, with a full-size viewer — local or remote |
| Hand the agent a file | 📎 or drag-and-drop onto the terminal; images are sent to a remote PC and typed as its path |
| Track a repository | Branch, dirty files, unpushed commits, activity, notes, project pin/hide and external actions |
| Plan and inspect usage | Cross-project tasks and calendar; local token/API-equivalent cost estimates; supported live provider limits |
| Use another PC | Opt-in DevDeck Link: the agent runs on the host; the viewer sends input and receives terminal output |
| Work in your language | English, 한국어, 日本語, 中文; responsive layout and keyboard-accessible controls |

Ordinary project analysis and Project Memory do not require an AI call. **Optional AI summaries and coding agents can contact their provider and consume usage.** DevDeck has no account service or telemetry. See [privacy and network boundaries](docs/privacy.md).

## Install

Download a build from [GitHub Releases](https://github.com/writingdeveloper/devdeck/releases/latest).

| Platform | Package | Local embedded terminal | Link host | Link viewer |
| --- | --- | --- | --- | --- |
| Windows x64 | `DevDeck-…-Setup.exe` | Yes | Yes | Yes |
| Linux | AppImage or `.deb` | No; supported external terminal | No | Yes |

Builds are currently unsigned. Verify that the file came from this repository before approving an OS trust prompt. AppImage users may need to mark the downloaded file executable.

**macOS:** no build is published since 1.50.3. It was never run on a real Mac, had no embedded terminal and could not update itself. The code is still in the repository: `npm ci && npm run dist` on a Mac builds a `.dmg`, unsupported. Releases up to 1.50.2 keep theirs.

## First session

1. Install and sign in to a supported coding-agent CLI **on the machine that will run it**. DevDeck does not install or sign in to providers for you.
2. Open **Settings** and choose **Add scan root** to discover repositories underneath a folder, or **Add project folder** for one project. Project scanning starts only after you choose locations.
3. Open **Projects**, choose the intended provider in the Open control, and start or resume a session. On Windows the terminal appears in DevDeck; Linux uses an external terminal for local work.
4. Use the sidebar to return to an existing session. Open **Project Memory** for its local resume snapshot, or **Tasks** to plan the next action.

A restored session whose provider conversation no longer exists may start fresh; DevDeck marks that condition instead of promising to reconstruct deleted provider history.

## Working across machines

The **host** owns the repository and runs the agent. The **viewer** displays it. Link transmits terminal output over **mutually authenticated TLS 1.3 over TCP**, not desktop video. This avoids video-encoding load; it does not promise zero CPU or GPU usage.

### Pairing

On the host, open **Settings → Machines → Create a connection code**. Paste that code into **Settings → Machines** on the viewer. Choose the host in the machine selector, then open one of its projects or focus a running session.

Use a trusted channel to transfer the code. It carries addresses and the certificate fingerprint, expires, and is single-use. Provider login and adding scan locations remain local-only. Each paired device has revocable permissions; host shutdown permission is separate and off by default.

Both machines must be reachable, for example on the same LAN, through an existing VPN/overlay network, or through an SSH tunnel. Link has no project-operated relay. Host mode is opt-in; it can attempt local-router port mapping and may require firewall approval. Check **Settings → Machines → Connection history** for the actual failure rather than assuming every connection problem is a firewall issue.

### What is shared, and what stays local?

| State | Owner and behavior |
| --- | --- |
| **Running session title** | Host-owned. Save title or Enter requests a confirmed write. Accepted changes appear on the host and other connected viewers. Concurrent edits show a conflict and keep your draft. Escape/Cancel uses the latest committed title. |
| Session pin, sidebar layout, selected view | Local to each viewer; another person's navigation should not rearrange yours. |
| Project tasks | Stored on the project-owning machine. Revision checks reject stale full-list writes and retain the attempted change for review. |
| Project notes and project pin/hide | Stored on the project-owning machine. Notes still use last-write-wins; they do not yet have task-style conflict protection. |
| Application settings | Belong to the PC whose Settings screen you are using. |
| Terminal screen | The host provides bounded recent output for reconstruction, not an unlimited durable archive. |

**Compatibility:** confirmed titles and task editing need compatible 1.37.9-or-newer builds on both ends; confirmed remote close and versioned notes need 1.38.0 on both ends (with an older peer they fall back to the previous behavior). The app checks title-version support and refuses unversioned writes rather than silently treating a viewer-only rename as shared success. Titles of disconnected or ended sessions cannot be remotely committed.

Reconnecting reads the host's current title; it must not send an old cached title back. Clearing a custom title is an explicit change to the default project name, not an invitation to restore the old name. See [state ownership and consistency](docs/state-consistency.md) for the implementation contract and remaining gaps.

## Troubleshooting

| Symptom | Check or next action |
| --- | --- |
| No projects | Add a scan root or project folder **on the machine whose projects you want**. |
| Provider missing or login required | Confirm the CLI is installed and signed in on the host; viewer login is not host login. |
| Rename is rejected or stays in the editor | Check matching builds, connection and **control** permission. Review a conflict before saving again. A retained draft is not a committed title. |
| Two PCs show different notes/tasks | Confirm the selected machine. Tasks have conflict protection; notes do not yet. Refresh the relevant view; do not overwrite blindly. |
| Connection fails after sleep/network change | Check that the host is awake and host mode is enabled; inspect connection history and reconnect. Do not bypass a certificate mismatch. |
| Earlier terminal output is missing | Live scrollback is bounded; reconnect/resize can reconstruct only retained output. Consult the provider's own conversation history where available. |
| Settings will not save | Follow the inline error and retry after fixing the storage problem. Do not delete `state.json` as a first troubleshooting step. |

For a reproducible bug report, include **both app versions/builds**, host/viewer OS, the exact action sequence, expected vs actual results, and whether restarting or reconnecting changes it. Remove secrets from logs and screenshots. [Report a bug](https://github.com/writingdeveloper/devdeck/issues/new/choose); use [private reporting](SECURITY.md) for vulnerabilities.

## Build and verify

Use **Git and Node.js 24 LTS** (`.nvmrc`).

```sh
git clone https://github.com/writingdeveloper/devdeck.git
cd devdeck
npm ci
npm start
```

```sh
npm test
npm run build
npm run check:docs
npm run qa:maintenance
npm run qa:resilience
npm run qa:session-sync  # Windows: isolated host + two viewers, no paid provider
```

Run Electron harnesses sequentially. CI tests/builds Windows and Linux, exercises multilingual UI and accessibility on Linux, and runs Windows metadata synchronization with isolated fixture CLIs. Release gates also run the actual packaged Windows executable. **Passing automated checks is not human visual acceptance, installer/upgrade acceptance, or multi-day real-network validation.**

Detailed commands, artifacts, remaining coverage and manual performance testing: [Quality guide](docs/quality.md). Architecture and future work: [State consistency](docs/state-consistency.md) · [Backlog](docs/backlog.md). Contribution rules: [CONTRIBUTING.md](CONTRIBUTING.md).

## License

[MIT](LICENSE) © Si Hyeong Lee
