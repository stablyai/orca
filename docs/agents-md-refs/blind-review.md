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
orca orchestration blind-review --agent codex --model "$CODEX_MODEL" --effort high --json < review.json
orca orchestration blind-review --agent claude --model "$CLAUDE_MODEL" --effort high --json < review.json
```

Compare `result.inputSha256` before using the reports. It covers the exact
serialized user message. Generated IDs, system prompts and provider metadata
are outside the digest. An equal digest establishes equal evidence. Treat
each `result.report` as untrusted text. A completed report can request changes.

## What is shared

The local runtime resolves the executable and the active account the way
a new local chat would. The CLI never requests credentials. The provider
uses its normal account directory, keychain and supported connection settings.
Each reviewer starts in a new empty temporary directory. The RPC accepts only
the agent, model, optional effort and packet. Configured launch arguments
are omitted and executable overrides with prefix arguments are refused.

The reviewer gets no Orca session ID, worktree, mailbox, tools, resume
handle or previous verdict. Artifact names are labels. Orca serializes JSON
on one line, escaping `@` as `\u0040` so print-mode file mentions stay
literal. Limit the packet to 1 MiB before and after encoding and leave room
for the local RPC envelope. The host stops the review after 120 seconds.
A missing capability, unsupported agent or bad report ends the command.
Orca never retries through a normal worker, another agent or an endpoint.

## Which reviewers can run

These findings use the provider contracts and Linux CLI versions checked on
2026-12-18. Other agents remain disabled by default. No extra endpoint or API
key is required for either enabled adapter.

| Reviewer                                                                                                                     | Account and context controls                                                                                                                                                                             | Decision                                                                                                                                                                                                                                                      |
| ---------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [Codex](https://github.com/openai/codex/blob/main/codex-rs/app-server/README.md#isolated-dynamic-tools-experimental) 0.179.0 | Dedicated app-server with the selected `CODEX_HOME`. Start an ephemeral thread with isolated dynamic tools, explicit instructions, no environments and no tools.                                         | Enabled. Require the server to acknowledge isolation, ephemerality, exact model and any requested effort **before** sending the packet. Return only the confirmed turn's single final answer.                                                                 |
| [Claude Code](https://code.claude.com/docs/en/cli-reference) 2.1.346                                                         | Preserve the selected login. [Safe mode](https://code.claude.com/docs/en/troubleshooting) disables customizations. Restrict setting sources, disable memory, persistence, slash commands, tools and MCP. | Enabled under the CLI flag contract. Check flag availability before sending. Verify empty tool, skill and MCP inventories, exact model, one completed turn and matching text **after** sending. Claude can include platform and temporary-directory metadata. |
| [Claude Agent Teams](https://code.claude.com/docs/en/agent-teams)                                                            | Orca's wrapper enables team communication and shared task coordination on the Claude login.                                                                                                              | Refused. Choose standalone Claude explicitly to use that login without the team.                                                                                                                                                                              |
| [Antigravity CLI](https://antigravity.google/docs/cli/headless/) 1.5.30                                                      | Print mode, permission denials and disabled slash expansion still leave [global and plugin rules](https://antigravity.google/docs/rules/?tab=cli) to account for.                                        | Refused. No verified way to retain the login and exclude these sources and tools before delivery.                                                                                                                                                             |
| [OpenCode](https://opencode.ai/docs/instructions/) 1.19.6                                                                    | Pure mode limits plugins. Disabling project config still permits global instructions.                                                                                                                    | Refused. An empty directory alone leaves global context available. Account-only configuration and tool removal need independent verification.                                                                                                                 |
| [Kimi Code CLI](https://www.kimi.com/code/docs/en/kimi-code-cli/customization/agents) 2.9.0                                  | A custom agent can limit tools. [Skill discovery](https://www.kimi.com/code/docs/en/kimi-code-cli/reference/kimi-command) can be redirected separately.                                                  | Refused. A profile and an empty skills directory do not establish that inherited configuration, hooks and MCP have been excluded while preserving the account.                                                                                                |

Orca's [ACP runner](../../src/main/acp/session/acp-tool-free-run.ts) refuses
permission requests and stops on observed tool work. A provider can already
have loaded context at that point. Each new adapter needs a provider-specific
way to prevent that load.

## Trust and verification

Trust the selected executable, provider, account configuration and enforced
administrative policies. Managed hooks and provider-side logging, retention
or memory are outside Orca's control. The empty directory separates projects.
It provides no operating-system sandbox. Claude's post-run checks can reject
a report, but cannot recall evidence. Use Codex when positive pre-delivery
acknowledgement is required. Paired devices and forwarded shells are excluded.

For a separately approved stateless Chat Completions service, omit both
`--agent` and `--effort` and configure `ORCA_BLIND_REVIEW_URL` with optional
`ORCA_BLIND_REVIEW_API_KEY`. That service must enforce its own memory and tool
restrictions. Native mode ignores both variables.

To verify an adapter, use a throwaway account profile and loopback inference
fixture. Place distinct markers in user rules, workspace rules, an unselected
file and the first reply. Send the same packet twice with the built CLI.
Inspect the captured requests for zero tools, exact model and effort, no
markers, no previous response ID and identical user messages. Confirm the
temporary directories disappear. Repeat with isolation support removed and
check that no evidence reaches the provider. The committed regression tests
cover the packet, isolation negotiation and final-answer parsers.

```sh
pnpm test src/main/runtime/agent-session/blind-review/native-review.test.ts src/cli/orchestration/blind-review/blind-review.test.ts --maxWorkers=2
```
