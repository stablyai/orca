# Publish a Bot for A2A clients

A2A publishing is off by default. Publishing belongs to the Bot, independently of its configured runtime, through the A2A 1.0 JSON-RPC binding. An external caller can supply text (for
example, a diff to review), receive a reply, and continue its own conversation.
It cannot run tools or use the Bot's private instructions, memory, files, skills,
connectors, workers, items, or other conversations.

## Setup

1. Choose a Bot and open **Sharing → A2A clients** in the owner's Orca.
2. Enter the HTTPS origin that already routes to this host's Orca HTTP/WebSocket
   listener. Configure TLS and the reverse proxy yourself; publishing does not
   open a firewall, create a tunnel, or make a private listener public. HTTP is
   accepted only for loopback development. Forward `/a2a/` and authorization and
   A2A version headers. Do not expose unrelated Orca routes through this proxy.
3. Write the public description and instructions. This text defines the Bot's
   published behavior and is visible in its Agent Card. It is the only owner
   content included in external sessions; SOUL.md and MEMORY.md are excluded.
4. Publish and create one key per client. Copy the key immediately: only its hash
   is retained. Give that client its key and the displayed discovery URL.

The discovery URL is
`https://your-host/a2a/<bot-id>/.well-known/agent-card.json`. Its Agent Card advertises
`JSONRPC`, protocol version `1.0`, text input/output, and bearer authorization.
Requests go to `https://your-host/a2a/<bot-id>` with `Authorization: Bearer <key>`,
`A2A-Version: 1.0`, and `Content-Type: application/json`. Standard clients such as
[`@a2a-js/sdk`](https://github.com/a2aproject/a2a-js) can discover this explicit card
URL and call `sendMessage`; no Orca pairing or custom protocol client is required.

## Access and lifecycle

Each key is scoped to one publication of one Bot. Context IDs are bound to that
key and publication. Reusing another key's context, even for the same Bot, fails.
External sessions carry an explicit non-owner identity, have no host tab, and use
the shared reply-only execution policy and an explicit Orca RPC refusal. The
currently configured runtime must enforce that same grant before it can execute.
There is no silent provider fallback. The runtime integrations below enforce the
boundary differently; ordinary guest/team-share chat is not a substitute, because
it can load the Bot's normal instructions and tools.

| Configured runtime | External execution                                                                                                                                                                                                         |
| ------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Claude             | Verified version >=2.1.248; literal SDK prompts, no tools/MCP/hooks/skills/plugins, no filesystem settings/automatic memory/connectors; inherited or unverifiable managed policy is refused.                               |
| Pi                 | Verified version >=1.0.4; no tools/MCP/extensions/skills/templates/context files, no project approval, explicit public system prompt and empty append (no APPEND_SYSTEM.md), no inherited launch resources.                |
| Codex              | Refused: existing feature switches do not eliminate model-defined tools such as `apply_patch`; filesystem preparation can precede approval, and the installed 0.174.0 app-server has no public deny-all tool-policy field. |
| Other Bot runtimes | Refused until their startup inputs and pre-execution boundary are verified; generic ACP cancellation after `tool_call` is too late to guarantee this grant.                                                                |

The other Bot runtime choices are antigravity, grok, opencode, omp, cursor, hermes,
copilot, opencode2, kimi, kiro, aug, goose, kilo, mimo-code, gemini, droid,
qwen-code, cline, devin, codebuddy, dsh and qoder-cn. They remain publishable and
revocable, but `SendMessage` returns `UnsupportedOperationError` (-32004). This
is an integration limit, not permission to route their requests through Claude.

A runtime change preserves the discovery URL, publication and keys. In-flight
requests are interrupted. A subsequent turn on a supported runtime creates a
fresh internal session and carries only this client's recorded input/reply pairs
(up to the most recent 96,000 characters), keeping its A2A `contextId`. No private
provider state crosses runtimes. Contexts created before portable history was
recorded must start a new context when switching; same-runtime follow-up still
works. Unsupported runtimes preserve discovery and revocation and reject new
execution. Their cards contain an explicit empty skills array and an unavailable
description; returning to a supported runtime restores the conversation skill.
A migration commits its new internal session only with a successful reply.
An interrupted same-runtime session is retired and never reused: the next turn
uses a fresh session with only the successful portable conversation. Retirement
failure is logged, never treated as proof of child exit; cleanup cannot target
a subsequent request's session. Failed
or interrupted migrations preserve the previous context, including after host
restart; retry a new turn with the original context ID and a new message ID.

Revoking a key removes its A2A contexts/receipts and interrupts active requests.
Unpublishing revokes all keys and contexts, including clients with cached cards.
Pausing, deleting, or shutting down the host also makes execution unavailable. Cancellation cannot undo work already
completed; this initial implementation deliberately provides no external tools.
Existing local conversation transcripts are retained by Orca's usual journal
lifecycle; revocation is not transcript deletion.

Send a new `messageId` for each new turn. Repeating the same ID and payload returns
the recorded reply without running the Bot again. A changed payload with the
same ID is rejected. Interrupted or failed admitted requests are not rerun:
the outcome may be unknown, so use a new ID only when a new execution is intended.
Receipt fingerprints are durable before execution; raw request input is saved
only with a successful reply. Inputs outside the most recent 96,000-character
portable window are removed, while reply receipts remain for idempotency.
Settlement first checks authorization, then durably prepares an interrupted
receipt and the prior context/history without publishing that state to listeners.
A crash at this point leaves a non-replayable receipt and forces a fresh provider
session on continuation. After preparation, a second authorization check is the
commit decision. Only then is the reply and bounded history written durably and
published to listeners. A later pause does not undo a turn committed before it;
key revocations serialize with settlement and still reject cached-card requests.
A failed durable write fences the store until restart; restart sees either the
prepared interruption or the authorized commit, never a provisional success.
Retention is bounded per key to 25 contexts
and 100 requests; replace the client key to reset its retained A2A history. At most
two requests per key run concurrently, with one active request per context.

Claude managed policy is checked in a fresh SDK worker with the selected account's
environment before each launch. The worker is a declared desktop and orcad
build entry; standalone builds bundle its SDK and verify it from an isolated
directory with no SDK package available. Any configured managed tier, policy helper,
unreadable policy or account remote-policy cache refuses execution. This is
deliberately conservative: CLI-level `disableAllHooks` cannot disable organization
hooks ([Claude documentation](https://code.claude.com/docs/en/hooks#disable-or-remove-hooks)).
Administrators and the installed CLI remain trusted; this preflight is a policy
snapshot, not an OS sandbox against subsequent administrative changes.

## Supported scope and verification

- Direct text replies only: no task lifecycle, streaming, push notifications,
  attachments, or extended cards. Unsupported operations return protocol errors.
- Request text: 32,000 characters; HTTP body: 64 KiB; reply: 64,000 characters.
  Active turns time out after two minutes.
- No automatic public-reachability check, relay ingress, per-client billing, or
  provider-independent filesystem sandbox. The owner must operate a reachable
  TLS endpoint and trusts the installed Claude runtime and host policy.
  The process retains the host's provider authentication environment and the Bot
  home as its working directory; this is a restricted model invocation, not an OS
  process sandbox. The installed executable, account/global configuration and
  managed policy remain trusted. No tools or client-triggered file/command
  expansion are available to the model.
- External launches require a verified Claude Code version of at least 2.1.248
  and an executable without configured prefix arguments. Unknown/older versions
  and wrappers with prefix arguments fail closed. Client prompts use the SDK's
  `verbatimPrompts` option on every turn, disabling `@path`, MCP-resource mention
  expansion and slash-command dispatch. Saved launch arguments, attachment
  directories, plugins, skills, Chrome integration and prompt suggestions are
  excluded; ordinary local sessions keep their existing configuration.
- The SDK integration tests use real loopback HTTP and the independent official
  A2A client. The runtime test adds real Bot session creation, delivery and reply
  attribution through real Claude and Pi runtime adapters with scripted provider replies. Claude uses an actual synthetic child process; Pi uses its scripted transport. This is not live model inference. Codex is exercised as a refused runtime, not as successful inference.
- Startup security tests exercise actual Bot prompt construction and Claude
  launch options against synthetic owner/client data; no real Bot is published
  and no live owner credentials are used.

Protocol reference: [A2A 1.0 specification](https://a2a-protocol.org/v1.0.0/specification/).
Claude's [SDK filesystem settings documentation](https://code.claude.com/docs/en/agent-sdk/claude-code-features)
explains why disabling tools alone is insufficient: filesystem settings, automatic
memory and inherited connectors need separate controls.

Runtime-control references: [Pi CLI flags](https://github.com/earendil-works/pi-mono/blob/main/packages/coding-agent/src/cli/args.ts),
[Pi resource loading](https://github.com/earendil-works/pi-mono/blob/main/packages/coding-agent/src/core/resource-loader.ts),
[Codex tool registration](https://github.com/openai/codex/blob/4c4f82e5fbd9fbbfa310010b9ac8c4871b58b258/codex-rs/core/src/tools/spec_plan.rs),
and [Codex patch preparation before approval](https://github.com/openai/codex/blob/4c4f82e5fbd9fbbfa310010b9ac8c4871b58b258/codex-rs/core/src/tools/handlers/apply_patch.rs).
A broader tool/filesystem grant would require a separate owner-visible publication
contract or a host sandbox, not removal of these guards.
