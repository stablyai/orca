# Factory MCP over HTTP (Q-129) and code mode (Q-130)

Status: phase 1 read tools, phase 2 actions and the standalone server are implemented
(`src/packages/quibo/src/factory-mcp`). The actions are not yet verified against a live herdr or engine.
Quibo's MCP client takes an optional `token` ref from the hub config.

```sh
pnpm --filter @quibo/core build
node src/packages/quibo/dist/factory-mcp/main.js --hub <hub-dir> --token-env QUIBO_FACTORY_TOKEN
```

The token needs at least 43 characters (`openssl rand -base64 32`). Add `--host tailscale` to serve
the tailnet; `--help` text is printed when a required argument is missing.

The actions are off unless the server gets a second, different token: `--act-token-env`,
`--act-token-env-file` with `--act-token-key`, or `--act-token-keychain`. `send_message` also needs
the project's HTTP `mcp` endpoint; the engine takes the sender from that connection.

An MCP server, owned by Quibo, that lets an agent or a phone on the tailnet see the state of a
factory and do a few safe things. It serves any project the hub knows; no tool or type is specific to
one.

## Scope

- Phase 1: read-only tools. Phase 2: message, pause, resume. Phase 3: code mode (Q-130).
- Never: approve, reject, close, merge, stop or create workers, run commands, read or write files,
  query the database with free SQL, or type free text into an agent's pane.
- Separate from the engine's own messaging MCP, which Quibo keeps consuming as a client.

## Design

The tools are plain typed functions in `@quibo/core`. Quibo's UI calls them in process and the MCP
server wraps the same ones, so both see the same data and the same redaction. Sources are the existing
adapters: ticket CLI (`list`, `show`, `status` only), the read-only Postgres reader, the host's worker
list, and the engine's MCP for messages.

| Tool            | Returns or does                                       | Phase |
| --------------- | ----------------------------------------------------- | ----- |
| `projects`      | Projects the hub knows and which tools each supports  | 1     |
| `tickets_list`  | Id, phase, title, flow, waiting on                    | 1     |
| `ticket_show`   | One ticket with body and recent events                | 1     |
| `inbox`         | Messages for an address, without acknowledging them   | 1     |
| `needs_owner`   | Items waiting on a human, each with its reason        | 1     |
| `workers`       | Named workers with status                             | 1     |
| `usage`         | Token or spend figures, if the project has a source   | 1     |
| `send_message`  | Message to an agent address                           | 2     |
| `worker_pause`  | Interrupts a working named worker                     | 2     |
| `worker_resume` | Sends the fixed resume prompt to an idle named worker | 2     |

Every tool takes a `project` id. A source a project lacks returns "unavailable", never an empty
result. Lists are paginated and long text is truncated, to keep agent context small.

`needs_owner` is built from what the engine already reports (human gates, `waiting_on` naming a
person, blocked workers), with the owner name taken from config. It shares its logic with the queue in
Q-048.

## Security

Network:

- Off by default. Listens on `127.0.0.1` or the machine's Tailscale address only, never `0.0.0.0`.
  If the Tailscale address cannot be determined, it does not start. No Funnel or public proxy.
- Checks the `Host` header and rejects requests that carry an `Origin` (DNS rebinding).
- Tailnet traffic is already encrypted, so no extra TLS. The token is still required on localhost.

Token:

- Bearer token, at least 256 random bits, compared in constant time.
- Referenced as a secret ref (keychain, env or env file), never stored in `workspace.json`. Quibo's
  client sends it from the hub's HTTP `mcp` endpoint, for example
  `"token": { "envFile": "secrets.env", "key": "MCP_TOKEN" }`, and never follows redirects with it.
- Two scopes, `read` and `act`, each with its own token. `act` includes `read`.

Approvals stay blocked:

- No approval tool exists, so no token can approve. This is an allowlist, not a filter.
- The server sets the message sender from the token; callers cannot choose it. Messages are marked as
  coming from the MCP, so no agent can mistake one for the owner's approval. The engine must not
  accept a message as an approval; this server cannot enforce that.
- Pause and resume reuse the existing worker actions, which only touch named workers and re-check
  status first. A blocked worker is never interrupted or resumed, because a keypress there can answer
  its prompt. The status is read again immediately before the keypress, but the two are not atomic: a
  prompt that opens between them can still receive it.

No secrets shown:

- Responses are built field by field: no environment, DSNs, config files, transcripts or raw errors.
- Free text (ticket bodies, messages) passes the same token-shape redaction as Q-128. It is best
  effort.
- That text is untrusted and may carry instructions; tool descriptions say it is data.
- Every call is logged with time, scope, tool, project and outcome, without payloads. Rate and size
  limits apply.

## Code mode (Q-130)

For data-heavy agents. Each tool call normally returns its full result to the model; here the agent
writes one short script against a typed API and only the script's final result returns.

1. Generate TypeScript declarations from the server's `tools/list`, so they cannot drift.
2. One tool, `run_script`, runs the script in a Deno subprocess.
3. The script calls generated functions; the parent process performs the real tool calls.

Sandbox limits:

- No permissions at all: no network, files, env, subprocess or FFI, plus `--no-prompt`,
  `--no-remote` and `--no-npm`. No Docker.
- Tool calls travel over stdio to the parent. This is stricter than allowing the MCP endpoint and
  keeps the token out of the script.
- Empty environment and temporary working directory.
- Caps on wall time, memory, number of calls, output size and concurrent scripts.
- Read-only tools only. Actions stay as plain MCP calls.
- Deno is optional. Without it `run_script` is not offered; nothing falls back to unsandboxed
  execution.

Plain MCP stays the default for simple agents. Pilot on one data-heavy flow (suggested: a status
digest across all tickets and workers), measuring input and output tokens, latency and answer
correctness on the same input before and after. Keep it only if tokens drop clearly without worse
answers.

## Open questions for the owner

1. Should the server run inside the Quibo app (simple, only up while the app is) or as a standalone
   process on the factory host (always up)? Proposed: standalone, same code.
2. Is one token per scope enough, or one per agent for attribution and revocation?
3. May agents hold an `act` token, or only you?
4. Which devices may reach the port? A Tailscale ACL would be the second layer (see Q-103).
5. Where should `usage` come from: session transcripts, the engine, or provider billing?
6. Stdio-only sandbox as proposed, or must scripts reach the MCP endpoint directly as the backlog says?
7. Which flow should pilot code mode?

## Task breakdown

| Task   | Work                                                     | Done when                                         |
| ------ | -------------------------------------------------------- | ------------------------------------------------- |
| Q-129a | Read tool functions and redaction in `@quibo/core`       | Quibo and a test client get the same data         |
| Q-129b | HTTP server: bind rules, token scopes, limits, audit log | Tests reject wrong bind, host, origin and token   |
| Q-129c | `token` ref in hub schema and MCP client                 | Quibo connects to the server with a keychain ref  |
| Q-129d | Message, pause and resume                                | Blocked worker untouched; no approval tool listed |
| Q-130a | Type generation and Deno runner                          | Tests show network, file and env access fail      |
| Q-130b | Pilot and measurement                                    | Before and after numbers recorded                 |
