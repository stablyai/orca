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

Check `result.requestedModel` for the selector passed to `--model` and
`result.model` for the ID confirmed by the reviewer. For example, a saved
profile can map a local alias to an API ID. Claude accepts its
[context window suffix](https://code.claude.com/docs/en/model-config)
on selectors such as `opus[1m]` and reports the resolved base model.
Codex and Neon confirm the model in their startup handshakes.

## What is shared

The local runtime resolves the selected account or model connection.
The calling CLI never receives credentials. Codex and Claude use the selected
account directory and supported connection settings from that agent's Orca
configuration. Blind review discards provider credentials and API endpoints
inherited from the host shell before applying those settings. This prevents
an ambient key from taking precedence over a [Claude login](https://code.claude.com/docs/en/authentication#authentication-precedence).
If you rely on a shell key alone, sign in or configure the agent in Orca first.
Orca supplies a short-lived access grant to Antigravity in a private home.
Each isolated CLI starts in a new empty temporary directory. The RPC accepts only
the agent, model, optional effort and packet. Configured launch arguments
are omitted and executable overrides with prefix arguments are refused.

The reviewer gets no Orca session ID, worktree, mailbox, Orca tools, resume
handle or previous verdict. Artifact names are labels. Orca serializes JSON
on one line, escaping `@` as `\u0040` so print-mode file mentions stay
literal. Limit the packet to 1 MiB before and after encoding and leave room
for the local RPC envelope. The host stops the review after 120 seconds.
A host admits two concurrent `--agent` reviews in a separate pool. Retry
`runtime_busy` after one finishes. Other long polls retain their capacity.
A missing capability, missing binding or bad report ends the command.
Orca never retries through a normal worker, another agent or an alternate endpoint.

## Which reviewers can run

Every ID in the [Orca agent catalog](../../src/shared/agent-launch/catalog/tui-agent.ts)
can author or review a packet. The local host checks the exact ID and rejects
disabled entries. The catalog lists 47 IDs as of 2026-12-18. Account support
depends on how the selected model is exposed.

### Isolated CLI launches

| Reviewer                                                                                                                     | Account and context controls                                                                                                                                                                                | Decision                                                                                                                                                                                                                                                      |
| ---------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [Codex](https://github.com/openai/codex/blob/main/codex-rs/app-server/README.md#isolated-dynamic-tools-experimental) 0.179.0 | Dedicated app-server with the selected `CODEX_HOME`. Start an ephemeral thread with isolated dynamic tools, explicit instructions, no environments and no tools.                                            | Enabled. Require the server to acknowledge isolation, ephemerality, exact model and any requested effort **before** sending the packet. Return only the confirmed turn's single final answer.                                                                 |
| [Claude Code](https://code.claude.com/docs/en/cli-reference) 2.1.346                                                         | Preserve the selected login. [Safe mode](https://code.claude.com/docs/en/troubleshooting) disables customizations. Restrict setting sources, disable memory, persistence, slash commands, tools and MCP.    | Enabled under the CLI flag contract. Check flag availability before sending. Verify empty tool, skill and MCP inventories, exact model, one completed turn and matching text **after** sending. Claude can include platform and temporary-directory metadata. |
| [Claude Agent Teams](https://code.claude.com/docs/en/agent-teams)                                                            | Orca's wrapper enables team communication and shared task coordination on the Claude login.                                                                                                                 | Start standalone Claude with that login. Skip the team wrapper and shared mailbox. Disabling either entry prevents Teams reviews.                                                                                                                             |
| [Antigravity CLI](https://antigravity.google/docs/cli/headless/) 1.5.30                                                      | Use the personal Google login with an isolated home and a minimal custom agent. Keep the host's [rules](https://antigravity.google/docs/rules/?tab=cli), skills, plugins and transcripts outside the guest. | Enabled for `gemini-4-neon` on Linux with bubblewrap. Verify the agent, strict mode, model and guest directory before sending. Reject any tool step. See the limitations below.                                                                               |

### Direct model requests

For all other IDs Orca resolves the model on the local host and makes one
request without starting a terminal, ACP session, agent process, plugin or
team. This works for terminal-only agents too. The [ACP permission
handler](../../src/main/acp/session/acp-tool-free-run.ts) can reject a tool
request after a harness has already loaded context. Skipping agent startup
keeps instructions, chat history, prior reasoning and filesystem tools out
of the review.

1. The runtime checks the selected ID's own Orca launch environment. It
   accepts one unambiguous API binding. Use the provider's exact API model ID
   for this route. A configured model must match. Credentials in the caller's
   shell, another agent's settings, or the optional blind-review URL never
   supply a missing key.
2. In the absence of a launch binding, the runtime can select a saved
   connection from the account formats below. A key and its endpoint stay
   together. An unknown model, unsupported auth scheme or ambiguous selection
   stops the request. Orca does not execute credential commands, interpolate
   file references or copy the raw config into the request.
3. The runtime builds a fresh [Chat Completions](https://developers.openai.com/api/reference/resources/chat/subresources/completions/methods/create),
   [Responses](https://developers.openai.com/api/reference/resources/responses/methods/create),
   [Messages](https://platform.claude.com/docs/en/api/messages/create) or
   [Gemini](https://ai.google.dev/api/generate-content) request. It sends
   fixed instructions and one serialized packet. It supplies no chat ID,
   previous response, tools, cache handle, user metadata or custom headers.
   HTTPS and literal loopback HTTP are allowed. Redirects, tool outputs,
   incomplete answers and unexpected extra messages fail the review.
   A separate reasoning field is discarded. Only Chat Completions and
   Responses can forward an effort setting on this route.
4. The response must identify the resolved API model in `model` or, for
   Gemini, [`modelVersion`](https://ai.google.dev/api/generate-content#v1beta.GenerateContentResponse).
   Use an exact ID. Chat Completions and Responses also accept the
   [published GPT-4.1 snapshot](https://developers.openai.com/api/docs/models/gpt-4.1)
   `gpt-4.1-2025-04-14` for `gpt-4.1`. Missing IDs and other mismatches
   fail the review. The optional Chat Completions endpoint uses the same check.

An agent-scoped binding takes precedence over saved profiles. It recognizes
`OPENAI_API_KEY`, `ANTHROPIC_API_KEY`, `GEMINI_API_KEY`, `DEEPSEEK_API_KEY`,
`XAI_API_KEY`, `MISTRAL_API_KEY`, `MOONSHOT_API_KEY` or `OPENROUTER_API_KEY`.
Use the same prefix for an existing `_BASE_URL` or `_MODEL` setting. Gemini
uses `GOOGLE_GEMINI_BASE_URL`. OpenAI also accepts `OPENAI_API_BASE`.
See the [exact host-side resolver](../../src/main/runtime/agent-session/blind-review/model-connection.ts).
Do not put a key or URL in the packet.

| Agent IDs                                                                                                                                                                                                                                                                            | Additional supported account sources and model selectors                                                                                                                                                                                                                                                                                                                                                    |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `opencode`, `opencode2`                                                                                                                                                                                                                                                              | Use the selected data account. Choose `provider/model`. Read [OpenCode](https://opencode.ai/docs/providers/) 1.x inline or saved API records for known providers. Version 2 can read a stored [Go](https://opencode.ai/docs/console/harnesses/) key from the selected database and ignores a stale 1.x file. Both accept a single self-contained custom provider with an explicit SDK, URL and literal key. |
| `kilo`, `mimo-code`                                                                                                                                                                                                                                                                  | Use the OpenCode-style provider/model and API record under the pinned Kilo or MiMo data directory.                                                                                                                                                                                                                                                                                                          |
| `pi`, `omp`                                                                                                                                                                                                                                                                          | Use `provider/model` and a literal [Pi](https://github.com/earendil-works/pi/blob/main/packages/coding-agent/docs/providers.md) API record in the selected account. Custom provider overrides need an agent-scoped binding.                                                                                                                                                                                 |
| `kimi`                                                                                                                                                                                                                                                                               | Resolve a [configured model alias](https://www.kimi.com/code/docs/en/kimi-code-cli/configuration/providers). Use the selected provider's literal key or an unexpired default managed Kimi Code access grant. No refresh token leaves the host.                                                                                                                                                              |
| `gemini`, `qwen-code`                                                                                                                                                                                                                                                                | [Gemini](https://geminicli.com/docs/get-started/authentication/) with API-key sign-in and an account dotenv key, or a single [Qwen](https://qwenlm.github.io/qwen-code-docs/en/users/configuration/model-providers/) settings model with a literal credential.                                                                                                                                              |
| `dsh`, `hermes`, `mistral-vibe`                                                                                                                                                                                                                                                      | Read one compatible binding from the account's own dotenv file. [DSH](https://github.com/deepseek-ai/deepseek-harness/blob/master/docs/user/guide/providers.md) uses the DeepSeek Messages API. [Vibe](https://docs.mistral.ai/vibe/code/cli/api-keys-profiles) requires the Mistral key.                                                                                                                   |
| `continue`, `openclaw`                                                                                                                                                                                                                                                               | Select one exact model in Continue's user `config.yaml` or a listed `provider/model` in [OpenClaw](https://docs.openclaw.ai/providers/openai-compatible) JSON. Use a literal API key.                                                                                                                                                                                                                       |
| `aider`, `copilot`                                                                                                                                                                                                                                                                   | Also recognize agent-scoped [Aider](https://aider.chat/docs/config/options) OpenAI and Anthropic options and [Copilot](https://docs.github.com/en/copilot/concepts/copilot-surfaces/copilot-cli) OpenAI or Anthropic BYOK settings.                                                                                                                                                                         |
| `codebuddy`, `openclaude`, `autohand`, `minimax-code`, `qoder`, `qoder-cn`, `goose`, `amp`, `kiro`, `crush`, `aug`, `cline`, `codebuff`, `freebuff`, `command-code`, `cursor`, `droid`, `rovo`, `grok`, `devin`, `ante`, `trae`, `muse`, `zcode`, `prime-agent`, `reasonix`, `jcode` | Use the agent-scoped binding above. There is no extraction of a vendor's private web session, keychain or interactive-only identity.                                                                                                                                                                                                                                                                        |

The common model route is portable. It requires a compatible existing
connection and a trusted provider that handles requests without adding
memory or tools. Having a terminal binary installed or being able to open a
chat does not establish that capability. No blind-review-specific endpoint
is needed when a supported binding is present. An agent ID selects the
connection. It does not reproduce the harness's behavior, system persona
or tools. An opaque vendor login alone can remain unusable.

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
   Ordinary account matching stays local. For a saved account, blind review
   checks the exact access token with Google's [UserInfo endpoint](https://developers.google.com/identity/openid-connect/openid-connect#obtainuserinfo)
   and requires its `sub` to match the saved subject. An email alone or an
   unavailable check stops the review before any artifacts are sent.
   Orca rechecks the selection and live grant before sending the packet.
   A review never restores or adopts a host login.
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
restrictions. Agent mode ignores both variables.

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
pnpm test src/main/runtime/agent-session/blind-review/{native-review,antigravity-review,model-review,account-models}.test.ts src/cli/orchestration/blind-review/blind-review.test.ts --maxWorkers=2
```
