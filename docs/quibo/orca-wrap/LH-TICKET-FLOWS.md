# Learning Heroes ticket flows in Quibo

**Goal:** Learning Heroes (LH) tickets run inside Quibo with the flows and human gates they have today.

- **Step 1 (this spec):** the engine can express the three LH flows, and they are proven with test data only.
- **Step 2 (later, needs the owner's OK):** the LH engine runs one canary ticket while the current LH factory keeps running.

**Source:** the LH flow file, `agents/flows/flows.json`, read on 22 Dec 2026. It calls itself a proposal and is only ever read. Nothing in the LH checkout changes.

## What is missing today

The LH engine already has `feature` and `bugfix` workflows, but they must not run yet:

| Gap                                                                 | Effect if agents were turned on now                                                                                               |
| ------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------- |
| A gate is a flag on a step, and an agent starts once it is approved | Approving `omar-merge-approval` starts an agent told only `Step: omar-merge-approval` and the ticket text. It could try to merge. |
| A step's `role` is dropped when the workflow is saved               | The spec agent gets no role instructions, so it may write code before the spec is approved                                        |
| Any member can approve                                              | A gate meant for the owner can be passed by someone else                                                                          |
| Steps only go forward                                               | A failed test or a requested change cannot return to the worker                                                                   |
| The ticket is `done` after its last step or once its PR is merged   | Deploy is never waited for                                                                                                        |
| The router knows only `bugfix` and `feature`                        | A chore runs as one of those                                                                                                      |

`run-agents` is off on the LH engine (checked 22 Dec), so none of this can happen now. **It stays off until step 1 is finished.**

## Step kinds

Every workflow step gets a `kind`. Existing workflows have none and keep working as they do now.

| Kind     | LH node kind | What the engine does                                    |
| -------- | ------------ | ------------------------------------------------------- |
| `agent`  | `llm`        | Starts a new agent session with the role's instructions |
| `person` | `human`      | Waits for a person. **Never starts an agent.**          |
| `check`  | `tool`       | Waits for facts from GitHub. Never starts an agent.     |

## Mapping

"Back to" is where the ticket goes when the step does not pass.

### Feature

| LH step         | Quibo step       | Kind   | Role   | Passes when                                                        | Back to                       |
| --------------- | ---------------- | ------ | ------ | ------------------------------------------------------------------ | ----------------------------- |
| `ticket`        | (ticket created) |        |        |                                                                    |                               |
| `spec`          | `spec`           | agent  | specer | The spec is committed and summarised on the ticket                 |                               |
| `approve_spec`  | `approve-spec`   | person | owner  | The owner approves                                                 | `spec`, with the owner's note |
| `worker`        | `implementation` | agent  | worker | The PR is ready for review                                         |                               |
| `tester`        | `verification`   | agent  | tester | The report says PASS for the PR's current commit                   | `implementation`              |
| `review`        | `review`         | check  |        | CI is green, review comments are answered, nobody requests changes | `implementation`              |
| `merge`         | `merge`          | person | owner  | GitHub says the PR is merged                                       |                               |
| `deploy`        | `deploy`         | person | owner  | The owner confirms the deploy                                      |                               |
| `close`, `done` | (ticket done)    |        |        |                                                                    |                               |

### Bugfix

The same from `implementation` onwards, with no spec. The worker must also add a test that reproduces the defect.

### Chore

| LH step         | Quibo step       | Kind   | Role   | Passes when                  | Back to          |
| --------------- | ---------------- | ------ | ------ | ---------------------------- | ---------------- |
| `brief`         | (ticket created) |        |        |                              |                  |
| `approve_brief` | `approve-brief`  | person | owner  | The owner approves           |                  |
| `worker`        | `implementation` | agent  | worker | The PR is ready for review   |                  |
| `review`        | `review`         | check  |        | As above                     | `implementation` |
| `merge`         | `merge`          | person | owner  | GitHub says the PR is merged |                  |
| `done`          | (ticket done)    |        |        |                              |                  |

## Gates

- **Only the owner role passes a `person` step**, in the app, the CLI or Slack. The engine refuses everyone else, including agents and machines.
- **Merge:** the owner merges on GitHub and the engine notices. Quibo has no merge action here. The step first shows whether CI is green and which commit was tested.
- **Deploy:** the owner deploys as today, then confirms it. A merged PR no longer closes a ticket whose workflow still has a `deploy` step.
- **New commits after a PASS** make that PASS out of date, so the ticket goes back to `verification`.
- **No PR** (the deliverable is a document or an answer): `review` is skipped, `merge` becomes the owner's approval of the deliverable, and `deploy` is skipped.
- **Product questions** may go to a product colleague, who is never a gate.

The LH hard barriers (merge, deploy, production writes, money or access answers, secrets, skipping git hooks) go into every LH role's instructions. **Instructions do not enforce anything:** an agent with the owner's GitHub login could still merge. Step 2 needs branch protection or a login that cannot merge.

## Differences from the LH file

| LH                                                                            | Quibo, first version                    | Why                                                             |
| ----------------------------------------------------------------------------- | --------------------------------------- | --------------------------------------------------------------- |
| A chore needs approval only for git hooks, CI, shared rules or a product repo | Always                                  | The engine cannot know what a chore will touch before it starts |
| A bugfix may skip the tester when behaviour does not change                   | Never skipped                           | The worker would be judging its own work                        |
| No limit on returns to the worker                                             | After 3, the ticket waits for the owner | Stops a loop from using up the quota                            |
| `close` writes `lessons.md`                                                   | Not included                            | It belongs to LH's own tools; decide in step 2                  |

The first two are stricter than LH, so no gate is lost.

## Where things live

- **Engine:** kinds, returns and gates are general features, in `src/packages/quibo-engine`. Nothing there names LH.
- **Definitions:** the LH workflows and roles stay in the LH org config repo, not in this public one. The new version waits on a branch, because the engine running today rejects files with unknown fields. It is applied together with the LH engine update in step 2.
- **Tests:** a neutral copy of the three flows, with invented names.

## Work

One at a time, in this order:

| Ticket | Delivers                                                                                                  | Done when                                                                     |
| ------ | --------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------- |
| Q-469  | Step kinds, role instructions in the prompt, owner-only gates, the `chore` type                           | An approved `person` step starts no agent, and a member's approval is refused |
| Q-470  | The ticket's position is stored; returns with a note and a limit; the PASS or FAIL report                 | A FAIL returns to the worker, and a restart resumes at the same step          |
| Q-471  | `review`, `merge` and `deploy` follow GitHub facts                                                        | A merged PR waits at `deploy`; a new commit after PASS is tested again        |
| Q-472  | LH definitions on their branch; all three flows run end to end on a temporary database with a fake runner | Every gate stops its flow, and no agent starts at one                         |

Personal workflows and tickets already in progress must behave as before in each of them.

## Before step 2

1. The owner's OK.
2. A way to stop agents from merging, as described under Gates.
3. The LH engine backed up and updated, then the definitions applied, with `run-agents` still off.
4. One invented canary ticket, limited so that the engine cannot pick up any other. The current factory must not pick up the canary.
5. A decision on `lessons.md`.
