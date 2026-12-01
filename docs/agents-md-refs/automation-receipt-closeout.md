# Automation receipt closeout: internal foundation

Status: **unavailable for activation**. This change supplies an internal receipt codec, native
binding and retained-run persistence contract, and excludes marked runs from legacy history and
terminal cleanup. It does not install a fresh-launch observer, register an RPC/CLI command, add a
settings flag, return receipts to Home, or close any session. No existing run is marked or backfilled.
The exported functions are preparatory host code, not a currently usable automation feature.

## Why automatic closure is blocked

`src/main/native-chat/agent-session-wire/termination/structured-agent-session-close-work.ts`
serializes close admission with journal/provider ingress and reports `sessionId` and
`idle | busy | unknown`. It cannot attest unsent composer drafts, personal interaction/takeover, or
all attached clients' input custody. Desktop composer state persists in
`src/renderer/src/components/native-chat/drafts/native-chat-composer-draft-persistence.ts`; mobile
has its own draft store in `mobile/src/session/native-chat/composer/drafts/`. Neither is an atomic
host close-admission witness. Unsubscribed/disconnected clients cannot be treated as empty.

The existing `closeStructuredAgentSessionChild` proves provider stop, but its `stopped` result does
not expose whether `retireCapturedStructuredSessionSurface` committed retirement. Its caller must
also verify exact live/saved tab absence and unchanged existing Home identity. Wiring closure now
would therefore weaken the requested contract. This foundation always returns a retention reason,
including `input-custody-unavailable` when every available receipt/turn/return gate passes.

## Internal receipt ingress v1

`registerAutomationCompletionReceipt(store, unknownPayload)` validates business evidence, verifies
artifact bytes through a host reader, rechecks native identity in the existing automation lane,
commits the run record, and reads the matching committed record back. Its injected store must read
durable storage for `readCommittedCloseout`, not an optimistic in-memory row. This PR does not
install that adapter in the runtime. Identical retries recommit safely after a failed flush; changed
receipts conflict. Failed receipts remain failures. Registration never stops a provider or returns
a result to Home.

The payload is strict and accepts **no session, automation, run, Home, fence or launch IDs**:

```json
{
  "schemaVersion": 1,
  "receiptId": "wrapper-attempt-unique-receipt",
  "jobKey": "local-inventory",
  "kind": "completion",
  "outcome": "no-work",
  "completedAt": 1796140800000,
  "summary": "No pending work.",
  "openWork": [],
  "sources": ["file:///approved/source.json"],
  "evidence": [{ "uri": "file:///approved/completion.json" }],
  "artifacts": [],
  "recovery": "approved recovery pointer"
}
```

`kind` is `completion | delivered`; `outcome` is `success | no-work | failed`. A delivering job
must provide an actual delivered `messageId` on at least one evidence entry. A draft, held result
or guard skip is not delivery. Orca checks the envelope; an eventual business adapter remains
responsible for verifying the external service's delivery acknowledgement. Completion requires
explicit evidence and allows an empty artifact list and no model output. Local non-delivering
jobs need no customer execution or external message.

An artifact entry is `{uri, sha256, size}` with lowercase SHA-256 and byte size. The host reader must
use approved, bounded local/connector reads; never fetch arbitrary receipt URLs with host
credentials. The core checks actual bytes against the manifest and refuses changed/unreadable
artifacts. Receipt and context fields must exclude private drafts and credentials.

## Native identity and ownership

The host alone supplies `AutomationCloseoutBinding`:

| Field                                  | Authoritative source required at eventual integration          |
| -------------------------------------- | -------------------------------------------------------------- |
| `automationId`, `runId`                | The scheduled native run, distinct from the wrapper attempt ID |
| `workspaceId`, `sessionId`             | Actual local fresh conversation created for this run           |
| `launchOperationId`, `promptMessageId` | Accepted native launch and its exact opening submission        |
| `runtimeFence`, `contextGeneration`    | Current native owner lease and conversation generation         |
| `homeSessionId`                        | Verified existing Home, distinct from the run conversation     |

Capture the immutable activation ID/floor and actual new-session ownership at trusted launch,
before prompt delivery. The capture function accepts only a dispatching future run and a fresh
local chat origin. Existing Home/caller/chat/thread-owner/reuse branches, terminal fallbacks,
remote surfaces and protected sessions are ineligible. Production resolution of those facts is
**not wired by this PR**; passing a title, model text, timestamp join or self-attested ID is never
a substitute. The activation floor is captured natively, never supplied by a receipt.

A future external ingress must resolve the calling local session using existing native caller
admission, derive its one eligible run from that native marker and lease, and revalidate after
artifact reads. A plain `local-cli` identity or a request's `callerSessionId` is insufficient.
Paired/SSH/WSL callers without equivalent proof must be refused. Do not expose the internal
`currentBinding` port as user-controlled JSON. This PR deliberately adds no public route that
would invite an adapter to self-attest ownership.

## Turn, return and retention

The retained record separately carries the final turn's exact opening message ID, turn item ID,
journal cursor and successful outcome. A Home return requires its exact existing session ID,
committed journal item/cursor and matching receipt hash. These are host observations, never
receipt payload claims. Storage acknowledgement is not a human-read or Home-agent-read claim.
Completed-plus-error remains `return-failed`; absent/failed receipts and failed/interrupted turns
retain. Receipt, turn and return may arrive in any order.

Every state in this foundation is `retained`. It has no stop/hide/closed state or close calls, so
it cannot duplicate Home sends or closes during recovery. The finalizer, idempotent Home append
and read-back, session-lane input admission, durable takeover revocation and stop/hide recovery
are still required. Those effects and their crash boundaries have not been validated here.

Once a native run has a `closeout` marker, terminal sweep, update drain, hook-review cleanup and
history pruning preserve it. This holds even with no receipt, after failure, after rollback, and
when an unmarked row aliases the same pane. The marker must never be removed to disable policy.
Unmarked runs retain existing behavior. Marked history is pinned; a bounded archival design is
required before live activation at scale. Downgrading to binaries without these guards has not
been proven safe and must not be used as the off switch.

## Adapter and release gate

There is **no receipt-registration or close-policy CLI/API in this PR or the inspected installed
build**. Do not edit runtime storage, call user-close RPCs, print a model sentinel or repurpose
`worker_done` to activate this feature. A downstream adapter can target this v1 payload shape in
isolated fixtures, but cannot yet submit it to a running Orca host.

Before commissioning a live adapter, ship and document a native receipt-ingress capability and a
separate safe-close capability only after their complete implementations exist. No capability is
advertised here, and the package version is not proof of support. The adapter must refuse absent
capabilities and require schema v1; the eventual CLI must check the execution host, including old
paired peers, before any configuration write. No command name for that future route is reserved
or claimed shipped by this document.

The eventual supported off switch must be reread inside serialized close admission, cancel
pending intents and retain receipts, Home notes, journals, recovery pointers and history. All
Homes, user/Manager/Task Management sessions and active workers/dispatches stay protected. A
24-historical-session inventory is evidence only and grants zero close authority.

## Validation boundary

Isolated tests exercise the real receipt parser/hash/artifact checks, receipt registration with
a temporary committed store and existing run-update code, native binding/floor exclusion,
read-back failure/restart/retry behavior, conservative gate evaluation, and legacy retention
exclusion. They use no models, connectors, schedules or installed app. They do not prove real
provider final-turn observation, Home return, multi-client draft/queue races, automatic close,
reopen or crash recovery between stop and hide. An isolated fake-provider canary must follow
the missing native admission/settlement integration; no UI success is claimed here.
