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
  silent by design, so only new work takes it; an approval reported after it rides the facet,
- Claude's session boundary, which only says no turn is running: its `blocked` "dialog open" report
  (resuming under another account) takes that row at once, and a SessionStart hook that lands after
  the report keeps it. A finished turn's row still waits out the 2 minutes,
- Copilot's `error`, which ends a working row at once, and its `blocked`, which takes one at once.
  While it reports `blocked`, a finished tool's hook doesn't clear the row's wait, and while it reports
  its turn open, a subagent's `Stop` doesn't end the row,
- Claude's open approval or question on a host without Orca's `PermissionRequest` hook (below), which takes a
  working row after 1.5 seconds. It belongs to that one dialog: a tool's hook doesn't clear it, since the
  asked call may be a twin whose own hook has yet to land. Claude's next report ends it, which comes before the
  asked tool's result, as does a turn end or the next prompt. After that only Claude's next report of a dialog
  brings a wait back.

The next hook event takes the pane back. The rule lives in
`server/program-status/hook-precedence.ts`; the parser and the mapping live in
`src/shared/program-status/`.

Claude ignores `CLAUDE_CODE_EVEN_MORE_DANGEROUSLY_SKIP_PERMISSIONS` while its settings have a `PermissionRequest`
hook, whatever tool it is for. So on a host that turns the variable on (Orca's Claude environment, Orca's own
environment or the login shell), Orca leaves its hook out of Claude's settings, its accounts' and `orca-status-hooks`,
and takes waits from Claude's own report (above). Everywhere else the hook stays and that report changes nothing.

Without the hook, a session outside bypass mode shows that it waits but has no approval card, and a coordinator
can't answer a worker's prompt. Orca touches only its own hook: another app's, or a `deny` or `ask` rule for Bash, Edit
or Read, still turns the variable off. SSH and WSL hosts keep the hook. A changed shell profile counts from Orca's
next start.

The variable lifts more than the prompt before removals such as `rm`: with Claude in Chrome it also skips the
safety check, the permission prompt and the extension's site permissions, in every browser connected to the
account.

**Hybrid:** beside whichever producer owns the row's state, the program's OSC 7501 report rides
along as a facet (`programStatus`: progress, its own one-line message, and blocks such as sign-in).
It comes only from the OSC 7501 channel, lives in `server/program-status/facet-store.ts`, is
attached to rows at publish time, and never sets state; it only lets Claude and Copilot rows keep theirs. What each surface shows is decided by
one resolver, `src/shared/program-status/presentation.ts`.

**tmux:** tmux drops OSC 7501 by default, so only hooks reach Orca. Copilot wraps its reports for tmux;
with `set -g allow-passthrough on` in the user's tmux config they arrive (live, 1.0.129, tmux 3.8). Other
agents weren't checked. Orca doesn't set it, because it lets any program in that tmux pass sequences through.

## When Orca installs status hooks

Opening an interactive agent terminal or split installs hooks for that agent on its execution host.
Orca checks the command as well as any agent label. Opening a shell, reconnecting a terminal,
starting Chat, signing in, checking a CLI version or enabling status in Settings leaves new
registrations for the next agent launch. An existing installation can still report from a shell.
The desktop shows a notice on the first accepted local event for each agent. Turning it off
applies to that agent.

For a command override, the agent's arguments decide whether it opens a session. For example,
`ollama launch opencode --` forwards Orca's prompt or resume arguments to OpenCode.
`ollama launch opencode --config` does no hook setup. If a wrapper or shell expansion hides
the command or its arguments, Orca skips installation. A labelled pane can still use that
agent's existing plugins. A quick command can return to a shell, so an unlabelled pane
retains access to installed plugins for enabled agents.

Startup can refresh existing Orca scripts and plugins. It leaves missing registrations and
new Codex approvals for the next launch. For example, after upgrading from Codex 0.128,
open a Codex terminal in Orca once to approve the existing hooks and add newly supported events.
In WSL, reconnecting restores the relay. Open the agent in Orca to update its guest hook settings.

## OSC 7501 support matrix

_Last updated: 2026-12-24._ Each "✅ live" row was checked by running the real CLI in a PTY whose
terminal answered queries the way Orca does.

**Columns:**

- **Probe:** whether the agent waits for the terminal to answer `OSC 7501 ; ?` before it sends
  anything (Orca answers).
- **Kinds:** which `blocked` reasons it names: `permission`, `question`, `auth`.
- **Children:** whether it reports subagents as child records.

### Agents that send OSC 7501

| Agent                              | Verified                                 | Probe                                      | Kinds                                        | `msg` content                                                  | Children                        | Orca integration                                        |
| ---------------------------------- | ---------------------------------------- | ------------------------------------------ | -------------------------------------------- | -------------------------------------------------------------- | ------------------------------- | ------------------------------------------------------- |
| Claude Code (`claude`) ¹           | ✅ live, 2.1.355 (since 2.1.295)         | required                                   | all three                                    | task summary, "approve Write: …", "answer: Q? (A · B)", errors | ✅ subagents, background shells | hooks                                                   |
| Codex (`codex`)                    | ✅ live, 0.179.0                         | sends without asking                       | permission seen; question and auth in source | none                                                           | —                               | hooks                                                   |
| Grok (`grok`)                      | ✅ live, 1.0.116                         | required (`on` forces it)                  | all three                                    | live phase ("Responding"), the action to approve               | ✅                              | hooks                                                   |
| Kimi Code (`kimi`)                 | ✅ live, 2.10.2                          | required (`PI_PROGRAM_STATUS=1` forces it) | all three                                    | session title, error text                                      | ✅                              | hooks; reports as `app=kimi-code`                       |
| Copilot (`copilot`)                | ✅ live, 1.0.129 (since 1.0.106)         | sends without asking                       | permission, question                         | none                                                           | —                               | hooks                                                   |
| Antigravity (`antigravity`)        | ✅ live, 1.6.2                           | required                                   | all three                                    | the action, the question, the reply on `done`                  | —                               | hooks                                                   |
| pi (`pi`)                          | ✅ live, 1.10.0                          | required (`PI_PROGRAM_STATUS=1` forces it) | all three                                    | session name, dialog title, first line of an error             | —                               | extension                                               |
| oh-my-pi (`omp`)                   | ✅ live, 19.8.9                          | sends without asking                       | permission, question                         | on `blocked`/`error` only                                      | —                               | extension                                               |
| OpenCode (`opencode`, `opencode2`) | ✅ live, 2.6.6 (since 2.0.29)            | sends without asking                       | permission, question                         | a generic line                                                 | — ²                             | plugin                                                  |
| Qwen Code (`qwen-code`)            | source, 0.31.1                           | sends without asking                       | all three                                    | what it waits for                                              | —                               | hooks                                                   |
| Hermes (`hermes`)                  | source, 1.1.0                            | sends without asking                       | all three                                    | the command, the question, errors                              | —                               | plugin                                                  |
| Crush (`crush`)                    | source, 1.1.0                            | sends without asking                       | all three                                    | a generic line                                                 | —                               | none                                                    |
| Mistral Vibe (`mistral-vibe`)      | ✅ live, 3.2.9 (state only)              | sends without asking                       | permission, question (source)                | session title, the approval or question, errors                | —                               | none; reports as `app=vibe`                             |
| Goose (`goose`)                    | source, 1.64.0                           | sends without asking                       | permission, question                         | tool name or question                                          | —                               | none                                                    |
| Kiro (`kiro`)                      | reported on 3.1.0 (#40567), not run live | —                                          | —                                            | —                                                              | —                               | hooks; reports as `app=kiro-cli`                        |
| Qoder (`qoder`)                    | source, 1.1.106 (CN 1.1.110)             | —                                          | —                                            | —                                                              | —                               | hooks; reports as `app=qodercli` (CN: `app=qoderclicn`) |

### Agents that didn't send OSC 7501 when last checked

| Agent                                              | Checked                                   | Orca integration           |
| -------------------------------------------------- | ----------------------------------------- | -------------------------- |
| Gemini (`gemini`)                                  | source, 0.74.1 (2026-12-24)               | hooks                      |
| Kilocode (`kilo`)                                  | installed package and source (2026-11-17) | —                          |
| Cursor (`cursor`)                                  | installed binary 2026.06.02               | hooks                      |
| Amp, Droid, Muse, Devin                            | installed binaries (2026-11-17)           | hooks                      |
| CodeBuddy (`codebuddy`)                            | installed package (2026-11-17)            | hooks                      |
| Jcode (`jcode`)                                    | installed binary 0.95.0                   | hooks                      |
| Freebuff, DeepSeek (`dsh`)                         | source (2026-11-17)                       | hooks (dsh)                |
| Command Code, ZCode, OpenClaude, Mimo, Prime Agent | not checked                               | hooks / plugin / extension |

¹ Claude Code stops putting its `⠂`/`✳` status glyph in the window title once Orca answers the
probe. So everything that read that glyph reads the program's activity instead while it reports:
the title trackers (`createAgentStatusTracker`, and `classifyPtyTitleStatus` in main) and the
Escape-interrupt check (`ClaudeTerminalInterruptTracker`). Activity ends when the shell prompt
returns or the terminal resets, even though a `done`/`error` record stays on screen, so a later
agent in the same pane is classified by its own titles again. Because answering changes what Claude
paints, a client answers for a remote Orca host only when that host advertises
`terminal.program-status.v1`.

² OpenCode's root record covers the visible session, and its child records are other open sessions,
not subagents. Orca ignores them.

## Could an agent drop its hook for OSC 7501?

Not today. OSC 7501 has no field for the prompt, tool input, assistant reply, model, or provider
session id. Native chat, resume, sidebar previews and notification text all need those. An agent
can move to OSC 7501 only once its OSC 7501 output, or another channel, carries the same data.

Events Orca no longer installs, because the rows are the same without them: Antigravity
`PostInvocation`, and Copilot `subagentStart`, `subagentStop` and `preCompact`. The listener still
accepts them from older installs. Copilot's `permissionRequest` looks redundant and is not: when
tools run in parallel, it is what puts the tool awaiting approval on the row.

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

| Agent                                                                                                                         | Tool events Orca receives        | Blocks?                                             |
| ----------------------------------------------------------------------------------------------------------------------------- | -------------------------------- | --------------------------------------------------- |
| Claude Code (POSIX)                                                                                                           | PreToolUse, PostToolUse(Failure) | yes                                                 |
| Claude Code (Windows `.cmd`)                                                                                                  | same                             | no: prints `{}` first; follow-up                    |
| OpenClaude, Qoder, Qwen Code, CodeBuddy                                                                                       | same, via Claude's script        | no: their honoring of Claude's output is unverified |
| Codex, Droid, Devin, Kimi, Muse, ZCode, DSH, Command Code, Copilot, Grok, Antigravity                                         | PreToolUse/PostToolUse           | no: reply discarded                                 |
| Gemini (BeforeTool/AfterTool), Cursor (preToolUse, beforeShellExecution, …), Kiro, Jcode (pre_tool, posted in the background) | their own names                  | no                                                  |
| Amp, Hermes (plugins)                                                                                                         | tool.call / pre_tool_call        | no: posts are not awaited for a decision            |

SSH and WSL agents post to a relay on their host, which answers locally and forwards status
only, so their tool calls are not hooked yet.
