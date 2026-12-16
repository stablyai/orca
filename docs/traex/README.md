# TraeX integration with Orca

[中文](README.zh-CN.md)

Orca runs TraeX as a chat agent and a Bot backend. Its internal agent identifier is `trae`; the executable is `traecli`.

## Architecture

```mermaid
flowchart LR
    UI[Orca chat / Bot] --> Host[Orca ACP session host]
    Host -->|traecli acp serve| CLI[TraeX CLI]
    CLI --> Model[Signed-in account / model]
    Model --> CLI --> Host --> UI
```

- Register `trae` in native chat, Bot selection, permissions, linked skills, and conversation naming.
- Reuse the ACP host to run `traecli acp serve`; require CLI version `0.221.0` or later.
- Discover models with `traecli models --json`. Each model's `name` is both the display label and the ACP selection value.
- Bind the host user's `.trae` account directory with `TRAE_HOME`. Executable search directories include `~/.local/bin` and `~/.bin`.
- Append Orca instructions through the top-level `systemPrompt` extension on ACP `session/new`, after checking the advertised capability.
- Prefer ACP `resume` for existing sessions. TraeX retains the initial instructions with the session; reopening does not replace them.

| Responsibility                                         | Source                                                                                  |
| ------------------------------------------------------ | --------------------------------------------------------------------------------------- |
| Launch, model discovery, account binding, instructions | `src/main/trae/trae-acp-launch-spec.ts`                                                 |
| ACP instructions and session extension                 | `src/main/acp/launch/acp-instructions.ts`, `src/main/acp/protocol/acp-session-setup.ts` |
| Sign-in commands                                       | `src/shared/agent-session/lifecycle/launch/agent-session-setup-commands.ts`             |
| Bot agents and linked skills                           | `src/shared/bots/bot-agents.ts`, `src/shared/bots/bot-skill-projects.ts`                |

## Setup

1. Install the TraeX CLI on the host that actually runs the agent. Ensure that host user's fresh login shell can find `traecli`. Local desktops and remote hosts use their own executable and account.
2. Check and sign in as the same host user:

   ```bash
   traecli --version
   traecli login
   traecli models --json
   ```

   To sign in on a remote host from another device:

   ```bash
   traecli login --sso-device
   ```

3. Select TraeX (`trae`) in Orca's chat agent selector, choose a discovered model, and send a question.
4. For a Bot, select the same agent and its working directory, then verify the Bot's own chat.
5. Close and reopen the conversation to verify session recovery and follow-up messages.

This integration uses the CLI's own account configuration and requires no additional Orca-specific TraeX configuration file.

## Verification and troubleshooting

- Executable missing: run `command -v traecli` as the actual host user and check the Orca process's executable search path.
- Models missing or account expired: run model discovery and sign-in as the same user; avoid signing in to another account directory.
- ACP launch failure: check the CLI version, `traecli acp --help`, and Orca's ACP launch logs.
- Instructions rejected: check whether ACP `initialize` advertises the object capability `sessionCapabilities.systemPrompt`.
- Session recovery failure: verify the original host, account directory, and TraeX session still exist. Do not mix another user's `.trae` account directory into this host.
