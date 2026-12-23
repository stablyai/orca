# Learning Heroes migration runbook (ARC-32)

**Goal:** move the Learning Heroes (LH) factory into Quibo in small steps that can each be undone.

**Status: a plan. Nothing here has been run against LH.** Agents on the LH engine stay off until stage 4, and every stage starts only after the owner says yes to that stage.

The flows, roles and gates are in [LH ticket flows](orca-wrap/LH-TICKET-FLOWS.md). This page covers only the move.

## Rules for every stage

- The LH product checkout is read-only. The current LH factory keeps running until stage 6.
- A ticket is worked on by one system only.
- One stage at a time. If a check fails, undo that stage and stop.
- Never print a token or an environment file. Never paste one into a ticket or a log.
- Run the commands from an up-to-date Quibo checkout.

## What blocks what

| Needed                                                          | From        | Blocks       | State on 23 Dec 2026                                      |
| --------------------------------------------------------------- | ----------- | ------------ | --------------------------------------------------------- |
| OK to update the LH engine                                      | Owner       | Stage 1      | Not given                                                 |
| OK for one real-agent canary                                    | Owner       | Stage 4      | Not given                                                 |
| The company's approval to store LH tickets and history in Quibo | The company | Stage 5      | [Waiting](ORGS-ENGINE-DESIGN.md#pending-company-approval) |
| The importer                                                    | Quibo       | Stage 5      | Not built                                                 |
| Who writes `lessons.md`                                         | Owner       | Stage 6      | Open                                                      |
| Approving from the Mac mini itself while it runs agents         | Owner       | Nothing here | Open (Q-527). Until then a second computer is required    |

Ask the company before stage 4 too: the canary's ticket is invented, but its agent reads an LH repository and the engine stores what the agent writes.

## Overview

| Stage                    | Changes LH?                       | Agents on? | Undo                                         |
| ------------------------ | --------------------------------- | ---------- | -------------------------------------------- |
| 0. Look                  | No                                | No         | Nothing to undo                              |
| 1. Update the engine     | LH engine and its database        | No         | The update's rollback command                |
| 2. Apply the definitions | LH organisation config, database  | No         | Restore the backup and the previous commit   |
| 3. Add the second Mac    | One new computer in the LH engine | No         | Remove that computer                         |
| 4. One canary ticket     | One invented ticket and its PR    | Yes, once  | Turn agents off from the second Mac          |
| 5. Import on hold        | Copies of tickets and history     | No         | Restore the backup made just before          |
| 6. Switch over           | The current factory stops         | Yes        | Agents off, then start the old factory again |
| 7. Retire                | The old factory is archived       | Yes        | Start it again from the archive              |

## Stage 0: look

Set these once per Terminal window. They pick the LH engine, not a personal one:

```sh
export QUIBO_ENGINE_LABEL=com.quibo.engine.lh
export QUIBO_ENGINE_ENV_FILE="$HOME/Library/Application Support/Quibo Engine LH/engine.env"
LH_CHECKOUT="$HOME/quibo"
```

Point the CLI at the LH engine with its own token file, as in [Engine setup](ENGINE-SETUP.md#3-use-it), and call it `quibo-engine-lh` here so it cannot be mixed up:

```sh
alias quibo-engine-lh='QUIBO_ENGINE_URL=http://127.0.0.1:7742 QUIBO_ENGINE_TOKEN_FILE="$LH_TOKEN_FILE" node "$LH_CHECKOUT/src/packages/quibo-engine/dist/cli/main.js"'
quibo-engine-lh machines
quibo-engine-lh list
scripts/quibo-engine-update.sh --checkout "$LH_CHECKOUT" --dry-run
```

Go on only when:

- [ ] `machines` shows `run-agents off` for every computer.
- [ ] No ticket is `running` or `stopping`.
- [ ] The dry run names the LH label and settings file, and has no `BLOCKED` line.
- [ ] The dry run says whether a **central database** would be migrated. If so, stop: there is no automatic rollback, so plan that restore first.
- [ ] No `WARNING` names another service on the same checkout.
- [ ] At least 12 GB of disk is free.

Write down the ticket count for each status, the schema number and the current commit. The LH checkout was on `cdb501e1fa9` with 32 migrations on 23 Dec; Quibo's `main` had 44.

## Stage 1: update the engine

**Needs the owner's OK.** Agents stay off.

1. Back up the roles and the database as in [Back up and restore](ENGINE-BACKUP-RESTORE.md#1-back-up). Copy the settings file and the token file too, at mode `600`. The update makes its own database backup as well, but that has no roles.
2. Run the dry run again, then the same command without `--dry-run`.
3. Keep the rollback command it prints.

Check:

- [ ] `status` says `Running`, on the target commit and schema.
- [ ] The ticket counts match stage 0.
- [ ] `run-agents` is still off.
- [ ] The app shows LH as connected, and its Tasks, Pipeline and Health pages load.
- [ ] The personal engines still answer.
- [ ] The engine log has no new error after 10 minutes.

**Undo:** run the printed rollback command. It restores the database too, so changes made since the update are kept only in a dump. If stage 2 was already done, also put the definitions folder back: the old engine rejects the new files.

## Stage 2: apply the definitions

The new roles and workflows wait on the branch `step-1-ticket-flows` of the LH organisation config repository. **Merging the files is not enough.** The engine reads them only when a ticket **without** a workflow is launched, and then saves them in its database. Until that happens it keeps the old `feature` and `bugfix`, whose gates are not safe, and has no `chore` (Q-536).

1. Check which folder the engine reads: `orgConfig.org`, under the dispatcher's `routing` options in the settings file. Look at that one value only. If there is no `routing`, the files are not used at all: stop and settle that first.
2. Write down that folder's current commit.
3. Rehearse with a **temporary** engine, an empty database and the `fake` runner, reading a copy of the branch. One invented ticket of each type must stop at every person step and start no agent at one.
4. Back up the LH database again.
5. Merge the branch by the repository's normal review, then update the folder.
6. With agents still **off**, create one invented ticket with no workflow and the line `Type: chore` in its text, and launch it. It loads the definitions, then waits because no computer runs agents.
7. Cancel that ticket at once. It was launched, so it would start as soon as agents go on.

Check:

- [ ] New ticket in the app lists `feature`, `bugfix` and `chore` with the steps in [LH ticket flows](orca-wrap/LH-TICKET-FLOWS.md#mapping).
- [ ] The invented ticket is cancelled and no agent ran.

**Undo:** restore the backup from step 4 **and** put the folder back on the commit from step 2. The folder alone does not undo it, because the definitions are also in the database.

## Stage 3: add the second Mac

This comes **before** agents go on. Afterwards the mini's token can no longer approve, add a computer or turn agents off.

1. On the second Mac, install the same Quibo version as on the mini.
2. Add it to the LH engine and issue its token **straight onto that Mac**. A copy left on the mini could be read by its agents. From the second Mac, over SSH:

   ```sh
   (umask 077; ssh MINI 'COMMAND-THAT-ISSUES-THE-TOKEN' > ~/.quibo-engine-lh-token)
   ```

   The command on the mini is `quibo-engine-lh token issue NAME`, after `machine add NAME`. An alias does not exist in an SSH command, so write out its full form.

3. Connect the app there to the mini's Tailscale address, port 7742. The LH engine must listen on that address (`QUIBO_ENGINE_HOST`). If it listens only on `127.0.0.1`, changing that needs the owner's OK and a restart.

Check, from the second Mac:

- [ ] `machines` lists both computers, both with agents off.
- [ ] Its `~/.quibo-engine-lh-token` is not empty and has mode `600`, and the mini has no copy.
- [ ] An invented ticket can be created and cancelled without launching it.
- [ ] `run-agents off MINI-NAME` is accepted. Agents are already off, so nothing changes, but it proves that this Mac may use the switch.

**Undo:** `quibo-engine-lh machine remove NAME` from the mini. The token stops working and the history stays.

## Stage 4: one canary ticket

**Needs the owner's OK for this one run.** The second Mac must be on and connected the whole time.

### Before turning agents on

Turning agents on is not limited to one ticket. The engine takes **every** ticket that is `open`, `waiting` or `needs-approval` and is not waiting for Launch. Tickets from before the update do not wait for Launch.

- [ ] The list has no such ticket except the canary. Cancel or finish the others only with the owner's OK. If that is not possible, stop here.
- [ ] **Auto-start** is off for LH.
- [ ] The engine's limit is one agent at a time.
- [ ] The current factory does not know the canary: no Notion card and no ticket there with the same title.
- [ ] The Claude account the agents will use is the one the owner chose, with enough quota left.
- [ ] [Keep credentials away from agents](CREDENTIAL-BROKER.md) is on, or the owner accepts it being off.
- [ ] A fresh database backup exists.

### Run it

1. Create the canary as a `chore`, in the repository the owner picks, with an invented and harmless change such as one line of documentation. Name the workflow explicitly, and check that the ticket shows its steps **before** Launch.
2. On the mini, turn agents on. Nothing may start, because the canary waits for Launch. If anything starts, turn agents off.
3. From the second Mac, press **Launch**. The ticket must stop at `approve-brief` with no agent started.
4. The owner approves from the second Mac. One agent starts.
5. When the PR is open, `review` waits for CI and review threads. The ticket then stops at `merge`.
6. **From the second Mac, turn agents off** as soon as it stops there. Do not wait for the merge.
7. The owner merges or closes the PR on GitHub.

Check:

- [ ] Exactly one ticket ran, and never more than one agent at a time.
- [ ] No agent started at a person step.
- [ ] Approve and Reject are not offered on the mini while its agents are on.
- [ ] The PR holds only the intended change. No agent merged, deployed or wrote to production.
- [ ] After step 6 the mini shows agents off, and its app is still connected to LH (Q-530).
- [ ] The current factory did not touch the canary, and its own tickets kept moving.
- [ ] Time and cost were written down.

**Undo, at any moment:** from the second Mac, `run-agents off MINI-NAME`, then cancel the canary and close its PR. If the second Mac is unreachable, stop the LH engine service on the mini. No new agent starts then, but look for an agent that is still running and stop it by hand.

Repeat with one `bugfix` and one `feature` canary, each with its own OK. Only they cover the tester, returns to the worker, the spec approval and `deploy`.

## Stage 5: import, on hold

**Blocked** until the company approves and the importer exists. Its rules are in [Importing Learning Heroes](ORGS-ENGINE-DESIGN.md#importing-learning-heroes).

1. Turn agents off and back up the LH engine again.
2. Copy a backup file of the current factory's data. Do not query the running factory.
3. Rehearse on a temporary database first, twice in a row: the second run must add nothing.
4. Import into the LH engine.

Check:

- [ ] Counts of tickets, by status, and of history entries match the source.
- [ ] Every imported open ticket is **on hold**, and none can be picked up.
- [ ] Ten tickets, picked at random, read the same in both systems.
- [ ] A search for common token formats in the imported text finds nothing.

**Undo:** restore the backup from step 1.

## Stage 6: switch over

**Needs the owner's OK and an agreed quiet hour.**

1. Stop new work in the current factory and let running tickets finish. List any that cannot.
2. Repeat stage 5 to bring over the latest changes.
3. Turn the current factory off. Keep its data and settings.
4. Turn agents on in Quibo, with the limit still at one.
5. The owner releases tickets one at a time, starting with a small one.
6. Raise the limit only after a full working day with no fault.

Check daily for a week:

- [ ] No ticket is being worked on in both systems.
- [ ] Every merge and deploy was made by a person.
- [ ] Gates are answered from the second Mac without waiting for the mini.
- [ ] Costs and quota are in the expected range.

**Undo:** turn agents off from the second Mac, wait until no agent runs, list the tickets that changed in Quibo since the switch, copy those changes over by hand, then start the current factory. The two do not sync, so the sooner this is decided, the less there is to copy.

## Stage 7: retire the old factory

After two weeks with no undo, and with the owner's OK: archive its data and settings, check that the archive can be read back, and only then remove its services. Deleting the archive is a separate decision.

## Stop at once if

- a ticket other than the canary starts in stage 4;
- an agent starts at a person step, or merges, deploys or writes to production;
- both systems work on the same ticket;
- a token or customer data appears in a ticket, log or PR;
- the second Mac cannot turn agents off.

Turn agents off first, then write down what happened, then ask the owner.

## Not proven yet

- The LH engine's update and rollback, with its real settings, database size and runner.
- A full workflow with real agents. The three flows have run end to end only with invented GitHub answers and agents. The one real-agent ticket so far, in another organisation, had no workflow.
- Q-530 on an installed engine: the app staying connected after agents are switched off.
- Approving from the second Mac while the mini runs agents, with two real computers.
