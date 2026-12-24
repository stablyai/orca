# Stopping agents on the only computer, and removing a computer

Status: built (Q-527), except `paused`. Removing a computer is done, and the owner chose option A
of part 2. See "What was built".

## The problem

An organisation with one computer can turn **Run agents** on but not off. While it is on, the
computer's token is a machine token, and `machines.setRunAgents` refuses machine tokens. The owner
needs a second computer, or a temporary token.

A computer also cannot be removed. Its token can be revoked, but its entry stays in every list and
in the "machines online" count.

## Why the refusal is right

Turning Run agents off deletes the machine token, and the engine then writes a new one to
`engine.env`. That new token speaks for a **person**: it can approve, launch and manage. The engine
waits until no claim is live, but a process that an agent left behind can outlive its claim. If an
agent could turn the switch off, it could wait for the new token and approve its own work.

So the danger is not stopping. It is the person's token that follows. Any fix has to keep the two
apart.

## Part 1: build now

### Pause: stop taking tickets

A new `paused` flag on a computer, separate from Run agents.

|                                     | Pause | Resume | Run agents off                       |
| ----------------------------------- | ----- | ------ | ------------------------------------ |
| The computer's own machine token    | yes   | no     | no (as today)                        |
| A person's token that may manage it | yes   | yes    | yes (as today)                       |
| Token changes                       | none  | none   | deleted, a person's token is written |

- A paused computer gets no new claims. The database refuses them too, so an older engine cannot
  claim past the pause.
- Running agents finish their step. Stopping one at once stays what it is today: cancel the ticket.
- An agent that pauses its own computer can only cause a delay, which the event log shows. It gains
  no rights.
- Pause travels between computers as an event, like the Run agents toggle, so a late heartbeat
  cannot undo it.

This is enough to end a real-agent test on one computer. Resuming still needs a person's token.

### Remove a computer

`machines.remove`, for a person who may manage that computer.

- The row stays, with a `removed_at` time: claims, costs, usage and evaluations point at it.
- Its token is deleted, Run agents goes off, and lists and counts leave it out.
- Refused for the computer you are using, for one with a live claim, and for machine tokens.
- A removed computer cannot get a token, claim or send heartbeats. To come back it registers again
  as a new computer.
- Workflow runner rules that name it are listed in the refusal, so no ticket waits for a computer
  that is gone.

## Part 2: the owner decides

Resuming, or turning Run agents fully off, on the only computer needs proof that a person is there.
A file or an environment variable is no proof: agents run as the same system user.

| Option                                        | How                                                                                                                 | For                                                                | Against                                                   |
| --------------------------------------------- | ------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------ | --------------------------------------------------------- |
| **A. System prompt in the app (recommended)** | The app keeps an owner key in the system's secure storage and uses it once per system prompt (Touch ID or password) | No second computer; an agent can open the prompt but not answer it | Needs work per platform; a headless server has no prompt  |
| B. Second computer only                       | As today, plus pause                                                                                                | No new secret                                                      | The only computer stays paused until another one connects |
| C. Confirmation in the app without a prompt   | A button                                                                                                            | Simple                                                             | Not safe: an agent that can drive the app could press it  |

With A, turning off must also end every process that an agent run left behind **before** the new
token is written, or keep that token out of `engine.env`. The second is stronger.

## What was built

Settings > organisation has a **Run agents** switch for the computer whose engine it is.

- Every change, on or off, asks in Quibo for the password of the computer's user. The system checks
  it, so it also works while the screen is locked. Only Quibo's window on that computer can ask.
  It replaced the system's own prompt (Touch ID), which nobody can answer behind a locked screen.
- The password goes to the check through its standard input. It is never in arguments, logs or
  files. After three wrong ones there is a wait of 30 seconds, which doubles up to 15 minutes.
- Turning on first makes an Ed25519 key. The private half is sealed by the system in the app's data
  (`quibo-owner-keys.json`). The engine keeps the public half and takes it only from this computer's
  token while that token still speaks for a person, so an agent cannot bring its own.
- Turning off sends a signature over this computer and the time. The engine accepts it for 60
  seconds and once. It never turns agents on.
- Agents at work finish their step. Their token keeps working until then, with a machine's rights
  only, so the app stays connected. The new token is written when no claim is live.
- A separate `paused` flag was not needed: Run agents off already stops new claims.

Not covered:

- Whoever drives the app while the password is typed can read it. A person or tool that types it over
  the debugging port must keep it away from agents.
- Restarting Quibo clears the wait after wrong passwords.
- Windows and Linux have no password check here yet. There, a second computer is still needed.
- If agents were turned on from the command line, the app has no key, so it cannot turn them off.
- While agents are on, this computer cannot approve. Turn them off first, or approve from another
  computer.
- The new token still goes to `engine.env`. Processes an agent left in its workspace are stopped
  when its run ends, but one that moved elsewhere could still read it.
- Turning on from the command line needs a person's token, not the password.

## Limits this does not change

Agents run as the owner's system user. One that goes looking can read that user's files, which can
include the engine's database address. These rules stop an agent from using Quibo's own commands to
gain rights. They are not a sandbox. Real separation needs agents under another system user, in a
container, or on another computer.
