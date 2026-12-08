# Publish a Bot for A2A clients

A2A publishing is off by default. This implementation supports reply-only Claude
Bots through the A2A 1.0 JSON-RPC binding. An external caller can supply text (for
example, a diff to review), receive a reply, and continue its own conversation.
It cannot run tools or use the Bot's private instructions, memory, files, skills,
connectors, workers, items, or other conversations.

## Setup

1. Choose a Claude Bot and open **Sharing → A2A clients** in the owner's Orca.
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
the existing tool-free host policy with Claude's tools disabled, strict MCP
configuration, disabled hooks, no filesystem settings or automatic memory, and
an explicit Orca RPC refusal. They retain only their own conversation transcript.
Other providers are refused: their startup configuration, inherited context and
tool enforcement have not been verified for this boundary.

Revoking a key removes its A2A contexts/receipts and interrupts active requests.
Unpublishing revokes all keys and contexts, including clients with cached cards.
Pausing, deleting, changing to an unsupported provider, or shutting down the host
also makes the endpoint unavailable. Cancellation cannot undo work already
completed; this initial implementation deliberately provides no external tools.
Existing local conversation transcripts are retained by Orca's usual journal
lifecycle; revocation is not transcript deletion.

Send a new `messageId` for each new turn. Repeating the same ID and payload returns
the recorded reply without running the Bot again. A changed payload with the
same ID is rejected. Interrupted or failed admitted requests are not rerun:
the outcome may be unknown, so use a new ID only when a new execution is intended.
Receipts are durable before execution. Retention is bounded per key to 25 contexts
and 100 requests; replace the client key to reset its retained A2A history. At most
two requests per key run concurrently, with one active request per context.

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
  attribution with a scripted provider. This is not live Claude inference.
- Startup security tests exercise actual Bot prompt construction and Claude
  launch options against synthetic owner/client data; no real Bot is published
  and no live owner credentials are used.

Protocol reference: [A2A 1.0 specification](https://a2a-protocol.org/v1.0.0/specification/).
Claude's [SDK filesystem settings documentation](https://code.claude.com/docs/en/agent-sdk/claude-code-features)
explains why disabling tools alone is insufficient: filesystem settings, automatic
memory and inherited connectors need separate controls.
