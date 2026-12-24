# Agents that wait for a person (Q-459)

When an agent asks a question, or a permission prompt outlasts its three minutes, the ticket goes to
Needs you with the question. The engine keeps the ticket's claim and keeps looking at the agent. Once
the agent works again, the ticket goes back to `running` and its result is delivered as usual.

The engine never answers, approves or dismisses anything. It only reads what the agent is doing.

## States

| State        | Ticket status             | Claim                              | Session record on disk | Uses a slot in `maxConcurrent` |
| ------------ | ------------------------- | ---------------------------------- | ---------------------- | ------------------------------ |
| Working      | `running`                 | This run, renewed every 30 s       | No result              | Yes                            |
| Waiting      | `needs-owner`             | The same claim, renewed every 30 s | `waiting`, no result   | No                             |
| Left waiting | `needs-owner`             | The same claim, lapses after 5 min | `waiting`, no result   | No engine is running           |
| Let go       | Whatever the person chose | Released                           | Final result           | No                             |
| Closed       | `needs-owner`             | Released                           | Final result           | No                             |

## What ends each state

| From         | What happens                                                   | To                                                           |
| ------------ | -------------------------------------------------------------- | ------------------------------------------------------------ |
| Working      | The agent asks, or one prompt stays open for 3 minutes         | Waiting. The question is posted, then the status is set      |
| Waiting      | The agent works, has finished, or asks something else          | Working, only if the ticket is still `needs-owner`           |
| Waiting      | A person moves the ticket: reopen, cancel, done, anything else | Let go                                                       |
| Waiting      | The agent's terminal is proven closed                          | Closed. The question stays, with a comment to reopen         |
| Waiting      | The claim is lost to another machine                           | Let go, and the agent is stopped                             |
| Waiting      | The engine stops or is killed                                  | Left waiting                                                 |
| Left waiting | The engine starts and the lease has lapsed                     | Waiting, under the same claim number                         |
| Left waiting | A person reopens the ticket                                    | Let go by the next run, before it starts its own agent       |
| Left waiting | The ticket was set to `done` or `cancelled` meanwhile          | Let go. A cancelled ticket's agent is also stopped           |
| Left waiting | Another machine claimed the ticket meanwhile                   | Not followed again. Its cost is counted when the ticket ends |

There is no time limit on waiting. "Cannot tell" (the app or Herdr is unreachable, or a row was only
restored) never ends it. An agent that was interrupted while it waited is still waiting: nobody has
told it how to go on.

## Rules

- **A person wins.** Going back to `running` is one transaction that locks the ticket and writes only
  if it is still `needs-owner` under our claim. With a central database the first change to arrive
  there stands, as for any other run.
- **Never two agents in one worktree.** Nobody can claim the ticket while the claim is held. After a
  reopen the run lets go first; the next run then closes the old agent before it starts another. Orca
  refuses to start when it cannot close it. Herdr goes on when the old agent is missing from its list
  and its pane is gone too, as it did before for a finished run.
- **Launch counts as reopening.** Launching a waiting ticket, from this machine or another, reopens it
  at once and starts when the claim is released, normally within seconds.
- **Answering from Quibo starts a new agent.** The answer is saved as a message on the ticket, which is
  then launched. The next agent's prompt has the last five messages people wrote, each after the
  message before it, and it works in the same checkout. The old agent's conversation is lost; to keep
  it, answer in its own terminal. Nothing is typed into that terminal from here: at a permission
  prompt, a stray Enter would approve it.
- **Slots.** A waiting run does not count, like a run waiting for approval: an unanswered question
  would otherwise stop the machine. A resumed agent is already at work, so it counts again at once
  even if all slots are full. The machine can then be over `maxConcurrent` for a while, and starts
  nothing new until it is below it. A waiting agent does keep its memory.
- **In the app.** The same rule decides what counts as running: a claim whose ticket is `needs-owner` or
  `needs-approval` shows as Waiting and is counted apart (`src/shared/quibo/waiting-agents.ts`).
- **Cost.** It is recorded once, when the run ends, from the whole transcript and under the same id
  as always. A question on its own records nothing, so a budget sees the money when the run ends.
- **Triage.** It does not start for a question. If the agent goes on and then fails, it does.
- **Other work.** The engine cannot tell an answer from new instructions typed in the same terminal.
  As for any run, what the agent commits in the ticket's worktree goes to the ticket's branch.

## Restart and a second engine

The runner's session record says that an agent waits, on what, and since when, so nothing is posted
twice. After a restart the engine follows the agent again when the old lease has lapsed, up to five
minutes later. A lease that is still live could belong to an engine that is still running.

If another engine released the lapsed lease meanwhile (it does so for a machine offline for ten
minutes), the engine reads the lease from the `claim.released` event and takes it back. The database
allows that only for a lapsed lease nobody claimed over. A cloud runner cannot read that event, so
its ticket then stays in Needs you until someone reopens it.

## Runners

Orca and Herdr both do this. Herdr shows an interrupted agent as idle, so its transcript decides;
without a Claude transcript an idle agent counts as finished.
