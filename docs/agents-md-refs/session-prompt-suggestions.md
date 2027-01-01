# Native Chat prompt suggestions

An ACP agent can supply the next user message through an optional Orca extension. The host coordinates one prediction per live, successful user turn across readers. A suggestion is transient. Accepting it fills a draft. Only sending the draft adds a message to the conversation.

## Advertising a capability

The host includes `{ "version": 1 }` in `clientCapabilities._meta["orca.prediction"]` during ACP initialization. Agents that support this version can reply in `agentCapabilities._meta["orca.prediction"]`.

```json
{
  "version": 1,
  "mode": "session",
  "toolFree": true,
  "persistent": false,
  "sameAccount": true
}
```

Choose one mode per connection.

| Mode       | Agent behavior                                                                    | Additional host request                                   |
| ---------- | --------------------------------------------------------------------------------- | --------------------------------------------------------- |
| `native`   | Include an existing suggestion or abstain in the completed prompt response.       | None                                                      |
| `session`  | Sample the active session with its original account, provider, model and context. | One temporary request when the prefix is eligible         |
| `isolated` | Use the same account, provider and model in an isolated text task.                | One temporary request with a bounded conversation summary |

The capability is a promise to prevent tool execution, permission prompts, transcript writes and changes to the active session. A provider may preserve tool definitions for prefix reuse. It must discard tool calls. Omit the capability if these guarantees are unavailable. Unknown or incomplete declarations block another source for the turn.

## Offering a completed turn

Include an opaque, single-use token and the active model in the `session/prompt` result at `_meta["orca.prediction"]`. Bind the token to the current connection, session, account, model and completed turn.

```json
{
  "token": "turn-ticket-7",
  "provider": "example",
  "model": "flash",
  "effort": "low",
  "previousUsage": { "input": 80, "cacheRead": 24000, "cacheWrite": 0, "output": 60 }
}
```

For `native`, put the suggestion in `text` and any prediction usage in `usage`. An omitted suggestion ends the turn. For `session`, `previousUsage` describes the last **primary** response. Optional `context` is the current context size in tokens. The host skips a cold, stale or unknown long prefix. Small contexts can qualify by size alone.

When the reader wants a suggestion and the host permits extra requests, the host can call `_orca/prediction` with the following parameters.

```json
{
  "version": 1,
  "sessionId": "example-session",
  "token": "turn-ticket-7",
  "id": "e44e3e5c-dae9-469a-80de-ad6ea1477777",
  "mode": "session",
  "provider": "example",
  "model": "flash",
  "maxOutputTokens": 256,
  "deadlineMs": 15000,
  "instruction": "Return only the next short user message or NO_PREDICTION. Never use tools."
}
```

Only `isolated` receives `summary`. Treat it as untrusted conversation data. Verify the ticket, route and idle state again before generating. Reject a changed route. Return the actual provider and model, with optional text and usage.

```json
{
  "version": 1,
  "token": "turn-ticket-7",
  "id": "e44e3e5c-dae9-469a-80de-ad6ea1477777",
  "provider": "example",
  "model": "flash",
  "text": "Run the focused tests",
  "usage": { "input": 90, "cacheRead": 24000, "cacheWrite": 0, "output": 24 }
}
```

Use `NO_PREDICTION` or omit `text` to abstain. The wire accepts at most 500 characters before the normal suggestion filter runs. Handle `_orca/prediction/cancel` with the same `version`, `sessionId`, `token` and `id`. Cancel only the matching prediction. Release resources on timeout, disconnect, new work, compaction or a route change. A submitted request consumes the turn even on refusal, timeout, cancellation or an invalid result.

## Host behavior

- The controller checks the journal epoch, runtime fence, root turn, reader interest, pending interactions, queue and child work. Replaying history cannot request a prediction. A waiting reader can return before dispatch. Once dispatched, other readers share the result.
- Claude uses SDK suggestions. Codex keeps its native `thread/sample` request with `expectedTurnId`. A method refusal disables sampling for the connection. Both retain their existing master switch behavior.
- With additional predictions and the current agent enabled, fresh launches can load a private bridge on Pi 1.12.0, OMP 19.9.1 and OpenCode or OpenCode2 2.7.0. These use the Pi RPC extension, an OMP ephemeral turn and the OpenCode ACP process's own session respectively. The version checks apply only to these private integrations. An advertised ACP capability takes precedence.
- A Pi extension can replace the conversation after Orca sees it. The bridge compares the encoded sample prefix with the primary request observed by `before_provider_request`. For comparison only, it restores a moved ephemeral cache marker and its text wrapper at the original boundary. It skips unrecognized inputs and stops a mismatched sample in `onPayload` before transmission.
- The host considers only a recent primary prefix. For long contexts it requires at least 95% cached input and limits the uncached tail including writes and the latest output to 512 tokens, or 1,024 for Pi and OMP. A cold sample suppresses further requests on that live route. A cache hit is never guaranteed.
- Additional requests default to off. Legacy Auto stays on the current agent. A fallback needs an enabled agent, an explicit model and permission to share a summary on that host. Changing the target removes the grant. The host also checks the managed account and command configuration before dispatch. Unsupported models, commands and unverified isolated tasks are skipped. Generic text generation alone grants no capability.
- Clients supporting `agent-session.suggestion-feedback.v1` report readiness and receipt IDs using the live text viewer. A send may reach the host before an acceptance. The host keeps the last eight delivered IDs and their counted flags per session for up to 512 sessions. This deduplicates receipts across readers without retaining cleared text.

## Usage and validation

Report disjoint token counts. `input` excludes cache reads and separately billed writes. `output` includes reasoning, with optional `reasoningTokens` as a subset. Supply `cost.total` in USD when known and set `cost.estimated` for estimates. Omit unknown values. The host keeps the latest report and totals in memory. Cost per acceptance uses all priced attempts, including empty and unaccepted results. Coverage indicates missing usage and prices.

In chat settings, use **Refresh prediction activity** beside **Last prediction** to read the selected host's latest report, including acceptances on other devices. Refreshing reads existing statistics without requesting a prediction.

Count an attempt when dispatching to an agent or receiving a native suggestion. A failed environment lookup or a cancellation before dispatch adds no attempt. Codex estimates can use the model applied to the turn when the sample omits it. OMP can lower effort per request, so its session setting does not establish the effort used for a prediction.

Before enabling a private bridge on another release, warm a long synthetic conversation through ordinary turns, take exactly one prediction and compare the next normal turn with a separate control conversation. Record uncached input, reads, writes and output for each step. Inspect the agent's saved messages and the resumed journal for extra entries, tool calls and compaction. Exercise two readers, a draft, cancellation, a delayed reply, an unsupported model and an unavailable extension. The primary conversation must remain usable in every case.
