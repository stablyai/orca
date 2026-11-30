# Agent status integrations

Orca learns what each agent is doing through two channels. Both write into the hook server's
status store.

| Channel                                                                                                    | How                                                                                                                                                                                                    | What it carries                                                                                                     |
| ---------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------- |
| **Managed integrations** (this folder)                                                                     | Per-agent hooks, plugins and extensions that POST to the loopback hook server. Installers are listed in `installation/managed-agent-hook-registry.ts`; each agent's code lives in `src/main/<agent>/`. | State, prompt, tool name and input, assistant reply, provider session id (resume and native chat), model, subagents |
| **OSC 7501** (Program Status Protocol, [spec](https://www.superlogical.com/rex/docs/build/program-status)) | The agent writes its own status into the terminal stream. Orca reads it from PTY output and answers the protocol's `?` probe.                                                                          | State, blocked `kind`, one free-text line (`msg`), child records                                                    |

**Precedence:** hooks win, and OSC 7501 fills in wherever they don't speak. That covers:

- hooks turned off,
- hooks not installed (a fresh SSH host, an agent run by hand),
- programs with no integration at all,
- hooks that went silent for 2 minutes on a state the program has since left. A finished turn is
  silent by design, so only new work takes it; an approval reported after it rides the facet.

The next hook event takes the pane back. The rule lives in
`server/program-status/hook-precedence.ts`; the parser and the mapping live in
`src/shared/program-status/`.

**Hybrid:** beside whichever producer owns the row's state, the program's OSC 7501 report rides
along as a facet (`programStatus`: progress, its own one-line message, and blocks such as sign-in).
It comes only from the OSC 7501 channel, lives in `server/program-status/facet-store.ts`, is
attached to rows at publish time, and never decides state. What each surface shows is decided by
one resolver, `src/shared/program-status/presentation.ts`.

## OSC 7501 support matrix

_Last updated: 2026-11-17._ Each "✅ live" row was checked by running the real CLI in a PTY whose
terminal answered queries the way Orca does.

**Columns:**

- **Probe:** whether the agent waits for the terminal to answer `OSC 7501 ; ?` before it sends
  anything (Orca answers).
- **Kinds:** which `blocked` reasons it names: `permission`, `question`, `auth`.
- **Children:** whether it reports subagents as child records.

### Agents that send OSC 7501

| Agent                  | Verified                                  | Probe                                      | States   | Kinds                | `msg` content                                                  | Children     | Orca integration | Use OSC 7501 for                                                              |
| ---------------------- | ----------------------------------------- | ------------------------------------------ | -------- | -------------------- | -------------------------------------------------------------- | ------------ | ---------------- | ----------------------------------------------------------------------------- |
| Claude Code (`claude`) | ✅ live, 2.1.302 (support since 2.1.295)  | required                                   | all five | all three            | task summary, "approve Write: …", "answer: Q? (A · B)", errors | ✅ subagents | hooks            | Fallback. Richest OSC 7501 of any harness, but no prompt and no session id. ¹ |
| Grok (`grok`)          | ✅ live, 1.0.60 (`program_status = auto`) | required (`on` forces it)                  | all five | yes                  | live phase ("Writing command…"), "Turn complete in 19s."       | ✅           | hooks            | Fallback                                                                      |
| pi (`pi`)              | ✅ live, 1.3.0                            | required (`PI_PROGRAM_STATUS=1` forces it) | all five | all three            | session name, dialog title, first line of an error             | —            | extension        | Fallback                                                                      |
| oh-my-pi (`omp`)       | ✅ live, 18.10.3                          | sends without asking                       | all five | permission, question | on `blocked`/`error` only                                      | —            | extension        | Fallback                                                                      |
| Codex (`codex`)        | ✅ live, 0.163.0                          | sends without asking                       | all five | none sent (0.163)    | none                                                           | —            | hooks            | Fallback; state only                                                          |
| Kimi Code (`kimi`)     | ✅ live, 2.6.3 (also in 2.5.3)            | required (`PI_PROGRAM_STATUS=1` forces it) | 3 of 5   | —                    | the turn's prompt                                              | —            | hooks            | Fallback; reports as `app=kimi-code`                                          |
| Kiro (`kiro`)          | reported on 3.1.0 (#40567), not run live  | —                                          | —        | —                    | —                                                              | —            | hooks            | Fallback; reports as `app=kiro-cli`                                           |

### Agents that don't send OSC 7501 yet

| Agent                                                                    | Checked                             | Orca integration           |
| ------------------------------------------------------------------------ | ----------------------------------- | -------------------------- |
| OpenCode (`opencode`, `opencode2`)                                       | installed binary v2.0.16 and source | plugin                     |
| Kilocode (`kilo`)                                                        | installed package and source        | —                          |
| Cursor (`cursor`)                                                        | installed binary 2026.06.02         | hooks                      |
| Amp, Droid, Hermes, Muse, Devin                                          | installed binaries                  | hooks                      |
| Qoder (`qoder`)                                                          | installed binary 1.1.65             | hooks                      |
| CodeBuddy (`codebuddy`)                                                  | installed package                   | hooks                      |
| Jcode (`jcode`)                                                          | installed binary 0.95.0             | hooks                      |
| Qwen Code, Freebuff, DeepSeek (`dsh`)                                    | source                              | hooks (qwen-code, dsh)     |
| Antigravity, Copilot, Command Code, ZCode, OpenClaude, Mimo, Prime Agent | not checked                         | hooks / plugin / extension |

¹ Claude Code stops putting its `⠂`/`✳` status glyph in the window title once Orca answers the
probe. So everything that read that glyph reads the program's activity instead while it reports:
the title trackers (`createAgentStatusTracker`, and `classifyPtyTitleStatus` in main) and the
Escape-interrupt check (`ClaudeTerminalInterruptTracker`). Activity ends when the shell prompt
returns or the terminal resets, even though a `done`/`error` record stays on screen, so a later
agent in the same pane is classified by its own titles again. Because answering changes what Claude
paints, a client answers for a remote Orca host only when that host advertises
`terminal.program-status.v1`.

## Kairo ownership and compatibility identifiers

Kairo owns its hook files, registration names, markers and installed executable names.
Kairo's CLI and terminal contracts are canonical: `KAIRO_CLI_COMMAND` names the session's
executable, `KAIRO_TERMINAL_HANDLE` names its terminal, `KAIRO_ENVIRONMENT` selects a
paired server, and `KAIRO_DEV_REPO_ROOT` marks a dev checkout. Sessions launched by older
builds must be restarted after an upgrade; the only legacy read is the relay fallback below.
These Orca identifiers remain only where they are an external contract or where renaming
would not change ownership:

| Identifier                                                                                                                                         | Why it remains                                                                                                                                                                                      |
| -------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `ORCA_AGENT_HOOK_*`, `ORCA_PANE_KEY`, `ORCA_TAB_ID`, `ORCA_WORKTREE_ID`, `ORCA_USER_DATA_PATH`                                                     | The hook wire contract already installed in agent sessions, generated scripts and plugins. Kairo reads and writes the same variables so a session survives an app restart.                          |
| `ORCA_TERMINAL_HANDLE`                                                                                                                             | Only the legacy relay CLI bridge reads it, for terminals started by older Kairo builds. `KAIRO_TERMINAL_HANDLE` wins when both are present; remove it when the bridge retires (revisit 2027-01-15). |
| `x-orca-agent-hook-*` headers and `X-Orca-Agent-Hook-Token`                                                                                        | Header names on the local hook HTTP protocol. They carry no path ownership and changing them would break already-installed hook scripts.                                                            |
| `ORCA_COPILOT_HOOK_EVENT`, `ORCA_ANTIGRAVITY_EVENT`, `ORCA_CURSOR_HOOK_RESPONSE`, `ORCA_JCODE_PAYLOAD_FILE`, `ORCA_PI_PREFILL`, `ORCA_OMP_PREFILL` | Per-agent event variables embedded in generated hook commands and extensions. They are part of the same installed hook contract, not resource ownership.                                            |
| `ORCA_CLAUDE_HOOK_PLUGIN_DIR`, `ORCA_CLAUDE_CONFIG_DIR`, `ORCA_CLAUDE_AGENT_VIEW_PLUGIN_DIR`                                                       | Launch-environment keys read by the installed Claude shell functions/extensions. The paths they point at are Kairo-owned; the keys stay stable for already-launched shells.                         |
| `--orca-uninstall-remove-agent-hooks`                                                                                                              | The NSIS uninstaller flag defined in `config/nsis/orca-installer-hooks.nsh`; changing it requires a packaged-installer change.                                                                      |
| `orca-agent-hook.exe`                                                                                                                              | The bundled native helper artifact name. Kairo copies the bytes under `kairo-agent-hook.exe`; the packaged artifact is not renamed.                                                                 |
| `orca-relay` (`nativeDepsPackageName`) and the Windows `orca-relay-` pipe prefix                                                                   | Distributed relay artifact/protocol names. Relay sockets and credentials live under `~/.kairo-remote` or `~/.kairo-relay`; the hash includes that Kairo-owned path.                                 |
| `/tmp/.orca-relay-`                                                                                                                                | Census prefix for legacy upstream relays; Kairo never creates new state there.                                                                                                                      |
| `orca.yaml`, `orca-plugin.json`, `engines.orca`, `.orca/types`, `.orca/shots`, `window.orca`                                                       | Workspace/plugin contracts shared with upstream plugin authors and existing repositories. They do not name Kairo's application home.                                                                |
| `.orca-profile-merge`, `.orca-set-aside-rollouts`, `.orca-history-cleanup.json`, `.orca-pre-share-db`                                              | Internal markers inside Kairo-managed account homes. They preserve existing Codex history and merge recovery; the homes themselves now live under Kairo roots.                                      |
| `compatibilityCliCommand` values `orca`, `orca-dev`, `orca-ide`                                                                                    | Older peers can still send these values over the orchestration compatibility RPC. Kairo uses `kairo` unless a peer names one.                                                                       |

Everything else in the hook subsystem uses Kairo-owned names: `~/.kairo/agent-hooks`,
`kairo-*-hook.*` scripts, `kairo-agent-hook.exe` installed copies, `kairo-managed-*`
markers, `kairo-status*` plugin registrations and `kairo-agent-view` bindings.

## Could an agent drop its hook for OSC 7501?

Not today. OSC 7501 has no field for the prompt, tool input, assistant reply, model, or provider
session id. Native chat, resume, sidebar previews and notification text all need those. An agent
can move to OSC 7501 only once its OSC 7501 output, or another channel, carries the same data.

## Keeping this table current

When an agent ships OSC 7501 support, or changes what it reports:

1. Run it in a PTY whose terminal answers `OSC 7501 ; ?` and record the reports.
2. If its `app` id differs from Orca's agent id, add the mapping to `APP_TO_AGENT_TYPE` in
   `src/shared/program-status/agent-status-projector.ts` (examples: `claude-code` → `claude`,
   `grok-build` → `grok`, `kimi-code` → `kimi`, `kiro-cli` → `kiro`). Otherwise hook precedence
   can't match its rows.
3. Update the row and the date above.

## Plugin tool hooks (`agent.tool.before` / `.after`)

The hook server runs plugins' `agent.tool.before` and `.after` on each tool event it receives, after
it records status (`tool-events/agent-tool-plugin-hooks.ts`). Only Claude Code's POSIX script waits for the
answer: it sends `X-Orca-Hook-Decision: claude-pre-tool-use-v1` on PreToolUse, waits at most 8 s
(Orca answers within 6 s), and prints Orca's `hookSpecificOutput` (a `deny`, or `updatedInput`
without an approval) or `{}`. A timeout, an error or Orca being down prints `{}`, so the call
proceeds as if Orca were not there. Every other script discards the reply, so for those agents
`agent.tool.before` only observes.

| Agent                                                                                          | Tool events Orca receives        | Blocks?                                             |
| ---------------------------------------------------------------------------------------------- | -------------------------------- | --------------------------------------------------- |
| Claude Code (POSIX)                                                                            | PreToolUse, PostToolUse(Failure) | yes                                                 |
| Claude Code (Windows `.cmd`)                                                                   | same                             | no: prints `{}` first; follow-up                    |
| OpenClaude, Qoder, Qwen Code, CodeBuddy                                                        | same, via Claude's script        | no: their honoring of Claude's output is unverified |
| Codex, Droid, Devin, Kimi, Muse, ZCode, DSH, Command Code, Copilot, Grok, Antigravity          | PreToolUse/PostToolUse           | no: reply discarded                                 |
| Cursor (preToolUse, beforeShellExecution, …), Kiro, Jcode (pre_tool, posted in the background) | their own names                  | no                                                  |
| Amp, Hermes (plugins)                                                                          | tool.call / pre_tool_call        | no: posts are not awaited for a decision            |

SSH and WSL agents post to a relay on their host, which answers locally and forwards status
only, so their tool calls are not hooked yet.
