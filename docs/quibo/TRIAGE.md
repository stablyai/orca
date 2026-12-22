# Triage agent (Q-364)

Status: implemented in `src/packages/quibo-engine/src/triage/`.

The code watchdog handles the cases it knows: it retries, restarts, takes a lease back and
recovers. A run it cannot explain goes to Needs you. Triage adds one step after that. The
engine starts a short-lived agent that reads the failure and does one of three things: retry with
a fix, requeue, or write a diagnosis. Triage costs nothing while runs succeed.

## When it runs

The ticket is already in Needs you when triage starts. Triage only follows these failures:

| Where      | Failure                                                            | May requeue                                    |
| ---------- | ------------------------------------------------------------------ | ---------------------------------------------- |
| Dispatcher | A step ends `crash`, `blocked` or `unknown`                        | Not for `unknown`: an agent may still be alive |
| Dispatcher | The run threw (`error`)                                            | No                                             |
| Recovery   | It cannot tell whether an earlier agent still runs (`cannot-tell`) | No                                             |

A `blocked` step may requeue only when a command failed, such as a push. An interruption is a
person's, so triage only diagnoses it. A question or a permission prompt starts no triage: the ticket
[waits for its answer](WAITING-AGENTS.md).

Known cases with their own way back never reach triage: usage limits, used-up budgets, rejected
gates, lost claims, cancels and person reopens.

## What it does

The agent gets the ticket, its last 20 comments and 30 events, the failure, and the last 200 lines
of the agent's terminal when the runner can read them (Orca runner: `orca terminal read`). It
answers with one of:

- **retry**: the ticket goes back to `open`. Its body gets a "Triage fix for the next run"
  section, which replaces any earlier one.
- **requeue**: the ticket goes back to `open` unchanged, for a transient failure.
- **diagnose**: the ticket stays in Needs you, and the lead gets one line.

Each verdict is also posted as a ticket comment and recorded as events: `triage.started`,
`triage.finished`, `triage.failed`, `triage.refused` and `triage.lead`.

A retry or requeue happens only if the ticket is unchanged since the failure: same version, still
`needs-owner`. If a person moved, edited or cancelled the ticket in the meantime, or the failure
does not allow a requeue, triage falls back to a diagnosis.

## Limits

- **One triage per ticket per hour** (`perTicketMinutes`). A failure inside that window gets no
  agent. If the last triage requeued the ticket, that run failing again means triage could not fix
  it. The lead is told once, and no agent runs. That holds however long the requeued run took.
- **Budget.** Each run passes `--max-budget-usd` (`maxCostPerRun`). No triage starts once spend in
  the last `budgetWindowHours`, plus a full `maxCostPerRun` for each triage still at work, would go
  over `maxCost`. The run is then recorded as `triage.refused`.
- **Spend.** A triage's cost is recorded as ordinary spend (`spend.recorded`) on its ticket and on
  the engine's machine (`dispatcher.machineId`), so ticket, project, machine and overall budgets
  count it. An engine with no machine refuses triage. On a cloud machine, a used-up budget for the
  ticket refuses triage as it refuses a run. The `triage.started` event carries the `spendUid` its
  cost is recorded under, and the triage cap is summed from those spend rows. A triage that fails
  is billed what it reported.
- **Restarts.** A triage this machine left open when its engine stopped can never report its cost.
  The next triage claim closes it with `triage.failed`, counting only the spend it recorded. Open
  triage on other machines still counts at `maxCostPerRun`.
- **What it may do.** The agent is headless Claude Code with no tools, no MCP servers, no plugins
  and no hooks. It only answers. The engine acts on that answer, and the only writes it makes are
  ticket status, ticket body and comments. A requeued ticket starts from step 0, so every gate asks
  for approval again. Triage cannot merge, deploy, approve a gate or reach an environment.
- **Untrusted input.** Ticket text, comments and terminal output are passed as data. The system
  prompt tells the agent never to follow instructions found in them.

## The org lead

When triage cannot fix a failure (a diagnosis, a requeue refused, a failed retry or a triage that
errored), it sends the lead one line. The line is:

1. posted on the ticket as `Triage → lead: …`,
2. recorded as a `triage.lead` event, which panels and the factory MCP can follow,
3. sent through `leadCommand` when one is set. The command gets the line on stdin, plus
   `QUIBO_TICKET_ID` and `QUIBO_TICKET_NUMBER`. Use it to message a running lead agent, for example
   with `orca terminal send`.

## Configuration

### Per organisation: the `triage` role

The instructions come from the first of these that exists:

1. The org config repo (when the dispatcher has `routing`): `roles/triage.yaml`, merged across the
   org, repo and personal layers like any other role pack. Its `prompt` becomes the guidance and its
   `model` picks the model.
2. An organisation agent definition named `triage` (Agents panel → Organisation).
3. The built-in guidance.

### Per workflow

A workflow in the org config repo can pick another role, or turn triage off:

```yaml
name: release
triage: triage-release # uses roles/triage-release.yaml
steps: [...]
```

```yaml
name: hotfix
triage: false # failures go straight to Needs you
steps: [...]
```

### Per engine: `QUIBO_ENGINE_OPTIONS`

```json
{
  "triage": {
    "enabled": true,
    "command": "claude",
    "model": "claude-sonnet-5-5",
    "timeoutMs": 300000,
    "perTicketMinutes": 60,
    "maxCostPerRun": 1,
    "maxCost": 10,
    "budgetWindowHours": 24,
    "leadCommand": ["/usr/local/bin/tell-lead"]
  }
}
```

These are the defaults, except `model` and `leadCommand`, which have none. With the `fake` runner,
triage calls no model. It returns the `fake` verdict (or a diagnosis) at `fakeCost`.

## Demo: a forced failure

Run an engine on the fake runner, with every run made to crash and triage made to retry:

```json
{
  "fakeRunner": {
    "default": { "outcome": "crash", "message": "Error: ENOSPC: no space left on device" }
  },
  "triage": {
    "fake": {
      "action": "retry",
      "diagnosis": "The disk filled during the build",
      "fix": "Run `pnpm store prune` before building"
    },
    "fakeCost": 0.12
  }
}
```

Create one ticket. Its history then reads:

```text
ticket.updated   {"status":"running"}
ticket.updated   {"status":"needs-owner","reason":"Error: ENOSPC: no space left on device"}
claim.released
triage.started   {"kind":"crash","step":"run","reason":"Error: ENOSPC: …","spendUid":"…"}
spend.recorded   {"machineId":"m","amount":0.12}
ticket.updated   {"body":"…Triage fix for the next run:\nRun `pnpm store prune` before building",
                  "reason":"Requeued by triage: The disk filled during the build","status":"open"}
triage.finished  {"action":"retry","cost":0.12}
ticket.updated   {"status":"running"}
ticket.updated   {"status":"needs-owner","reason":"Error: ENOSPC: no space left on device"}
claim.released
triage.lead      {"message":"Ticket #1 failed again after triage's retry: Error: ENOSPC: …"}
```

The first failure is triaged and retried with the fix. The second falls inside the hour, so no
second agent runs: the ticket stays in Needs you and the lead is told once.

Tests: `src/packages/quibo-engine/src/triage/triage.test.ts` covers escalation, dedupe, the budget
cap, triage spend counted against budgets, closing a triage left open by a restart, and refusing to requeue a ticket that was changed or may still have an agent. The tests need
`QUIBO_ENGINE_TEST_DSN`.

## Not done

- A triage that times out or is killed reports no cost, so none is billed or counted against `maxCost`.
- A triage left open by an engine that never comes back counts at `maxCostPerRun` until it leaves
  the budget window.
- The herdr runner cannot read terminal output yet, so its failures are triaged without it.
