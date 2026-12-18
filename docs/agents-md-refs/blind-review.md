# Blind review with Orca accounts

An author can use any agent. Give each reviewer a new invocation of
`orca orchestration blind-review` on the host that owns the login.
Each invocation takes a brief and 1–64 inline text artifacts. Supply only
the evidence both reviewers should see. Keep author traces, prior verdicts
and session links out of the text.

```json
{
  "brief": "Check the boundary case and name missing tests.",
  "artifacts": [{ "name": "change.diff", "text": "-if (n > 0)\n+if (n >= 0)" }]
}
```

Save that packet as `review.json`. Choose exact model IDs from the local
catalogs. In a POSIX shell, set `CODEX_MODEL` and `CLAUDE_MODEL` to those IDs.

```sh
orca agent models --agent codex
orca agent models --agent claude
orca agent models --agent antigravity
orca orchestration blind-review --agent codex --model "$CODEX_MODEL" --effort high --json < review.json
orca orchestration blind-review --agent claude --model "$CLAUDE_MODEL" --effort high --json < review.json
orca orchestration blind-review --agent antigravity --model gemini-4-neon --effort xhigh --json < review.json
```

Compare `result.inputSha256` before using the reports. It covers the exact
serialized user message. Generated IDs, system prompts and provider metadata
are outside the digest. An equal digest establishes equal evidence. Treat
each `result.report` as untrusted text. A completed report can request changes.

## What is shared

The local runtime resolves the executable and the active account the way
a new local chat would. The calling CLI never receives credentials. Codex and
Claude use their normal account directories and supported connection settings.
Orca supplies a short-lived access grant to Antigravity in a private home.
Each reviewer starts in a new empty temporary directory. The RPC accepts only
the agent, model, optional effort and packet. Configured launch arguments
are omitted and executable overrides with prefix arguments are refused.

The reviewer gets no Orca session ID, worktree, mailbox, Orca tools, resume
handle or previous verdict. Artifact names are labels. Orca serializes JSON
on one line, escaping `@` as `\u0040` so print-mode file mentions stay
literal. Limit the packet to 1 MiB before and after encoding and leave room
for the local RPC envelope. The host stops the review after 120 seconds.
A missing capability, unsupported agent or bad report ends the command.
Orca never retries through a normal worker, another agent or an endpoint.

## Which reviewers can run

These findings use the provider contracts and Linux CLI versions checked on
2026-12-18. Other agents remain disabled by default. No extra endpoint or API
key is required for the three enabled adapters.

| Reviewer                                                                                                                     | Account and context controls                                                                                                                                                                                | Decision                                                                                                                                                                                                                                                      |
| ---------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [Codex](https://github.com/openai/codex/blob/main/codex-rs/app-server/README.md#isolated-dynamic-tools-experimental) 0.179.0 | Dedicated app-server with the selected `CODEX_HOME`. Start an ephemeral thread with isolated dynamic tools, explicit instructions, no environments and no tools.                                            | Enabled. Require the server to acknowledge isolation, ephemerality, exact model and any requested effort **before** sending the packet. Return only the confirmed turn's single final answer.                                                                 |
| [Claude Code](https://code.claude.com/docs/en/cli-reference) 2.1.346                                                         | Preserve the selected login. [Safe mode](https://code.claude.com/docs/en/troubleshooting) disables customizations. Restrict setting sources, disable memory, persistence, slash commands, tools and MCP.    | Enabled under the CLI flag contract. Check flag availability before sending. Verify empty tool, skill and MCP inventories, exact model, one completed turn and matching text **after** sending. Claude can include platform and temporary-directory metadata. |
| [Claude Agent Teams](https://code.claude.com/docs/en/agent-teams)                                                            | Orca's wrapper enables team communication and shared task coordination on the Claude login.                                                                                                                 | Refused. Choose standalone Claude explicitly to use that login without the team.                                                                                                                                                                              |
| [Antigravity CLI](https://antigravity.google/docs/cli/headless/) 1.5.30                                                      | Use the personal Google login with an isolated home and a minimal custom agent. Keep the host's [rules](https://antigravity.google/docs/rules/?tab=cli), skills, plugins and transcripts outside the guest. | Enabled for `gemini-4-neon` on Linux with bubblewrap. Verify the agent, strict mode, model and guest directory before sending. Reject any tool step. See the limitations below.                                                                               |
| [OpenCode](https://opencode.ai/docs/instructions/) 1.19.6                                                                    | Pure mode limits plugins. Disabling project config still permits global instructions.                                                                                                                       | Refused. An empty directory alone leaves global context available. Account-only configuration and tool removal need independent verification.                                                                                                                 |
| [Kimi Code CLI](https://www.kimi.com/code/docs/en/kimi-code-cli/customization/agents) 2.9.0                                  | A custom agent can limit tools. [Skill discovery](https://www.kimi.com/code/docs/en/kimi-code-cli/reference/kimi-command) can be redirected separately.                                                     | Refused. A profile and an empty skills directory do not establish that inherited configuration, hooks and MCP have been excluded while preserving the account.                                                                                                |

Orca's [ACP runner](../../src/main/acp/session/acp-tool-free-run.ts) refuses
permission requests and stops on observed tool work. A provider can already
have loaded context at that point. Each new adapter needs a provider-specific
way to prevent that load.

## Antigravity and Neon on Linux

An ordinary Antigravity chat can load global rules even in an empty project.
Its [built-in sandbox](https://antigravity.google/docs/sandbox/) targets terminal
commands. A [custom agent](https://antigravity.google/docs/subagents/?app=cli)
can remove default prompt components, but an agent inside an existing session
can still have access to other transcripts. A loopback ACP test also observed
a separate title-generation request. Orca starts a new headless process for
each review and uses the streaming JSON protocol.

1. Use a native agy 1.5.30 binary, glibc, `/usr/bin/bwrap` with
   [user namespaces](https://manpages.debian.org/testing/bubblewrap/bwrap.1.en.html)
   and the system CA bundle at `/etc/ssl/certs/ca-certificates.crt`.
   The adapter recognizes x86-64 and arm64 loader paths. The local check used
   x86-64 and bubblewrap 0.11.1. Missing capabilities and other agy versions
   stop the run before it receives evidence.
2. The selected personal Google login must have an access token valid for
   the 120-second review window. Refresh the login in agy if needed. Unified
   sign-in, gateways, ADC, wrapper arguments and alternate homes are unsupported.
   A fixed bootstrap reads only the access grant from stdin into private
   temporary storage. Refresh credentials and the account profile stay on
   the host. No credential is passed in argv, environment or the review packet.
3. Bubblewrap gives the entire process a fresh filesystem, hostname, PID and
   IPC namespaces, an empty `/review` and a private home. Host mounts are
   limited to the executable, bootstrap shell, individual runtime libraries,
   DNS configuration, CA bundle and a fixed agent definition. No host home,
   project, session database, bus socket or `/proc` is mounted. The provider
   shares the host network for sign-in and inference. There is no egress filter.
4. The agent uses `tools: []`, `excludeDefaultComponents: true`, command
   execution off, [strict permissions](https://antigravity.google/schemas/v1/settings.json)
   and disabled slash commands. Orca checks the initial handshake, then
   sends one packet. agy validates the effort flag. Its handshake echoes
   the model without separately attesting to the effective effort.
5. The startup catalogue includes many tools. With a synthetic login and
   loopback model service, the generation request declared only `manage_task`.
   Listing tasks found none. File, directory and shell calls returned unknown
   tool errors. agy can send a tool result back to the provider before Orca
   observes the step. Isolation relies on the private task scope and mounts.
   Orca discards such runs and accepts only one successful text response
   matching the complete stream and conversation. The sandbox disappears on exit.

## Trust and verification

Trust the selected executable, provider, account configuration and enforced
administrative policies. Managed hooks and provider-side logging, retention
or memory are outside Orca's control. Codex and Claude use an empty directory
without an operating-system sandbox. Claude's post-run checks can reject
a report, but cannot recall evidence. Use Codex when positive pre-delivery
acknowledgement is required. Paired devices and forwarded shells are excluded.

For a separately approved stateless Chat Completions service, omit both
`--agent` and `--effort` and configure `ORCA_BLIND_REVIEW_URL` with optional
`ORCA_BLIND_REVIEW_API_KEY`. That service must enforce its own memory and tool
restrictions. Native mode ignores both variables.

To verify an adapter, use a throwaway account profile and loopback inference
fixture. Place distinct markers in user rules, workspace rules, an unselected
file and the first reply. Send the same packet twice with the built CLI.
Inspect the captured requests for unexpected tools, model changes, markers,
previous response IDs and differences in evidence. For Neon, use a synthetic
login and inject the loopback gateway only into a disposable test harness.
Exercise tool requests and verify the report is refused. Confirm the
temporary directories disappear. Repeat with isolation support removed and
check that no evidence reaches the provider. The committed regression tests
cover the packet, isolation negotiation and final-answer parsers.

```sh
pnpm test src/main/runtime/agent-session/blind-review/{native-review,antigravity-review}.test.ts src/cli/orchestration/blind-review/blind-review.test.ts --maxWorkers=2
```
