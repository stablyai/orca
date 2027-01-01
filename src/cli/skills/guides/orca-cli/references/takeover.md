# Bots: Take over a workspace, paired servers, other bots & chats

## Inspecting workspaces

`ORCA worktree ps --since 7d` lists your owner's workspaces, what each agent there was last asked and said, and which bot each is under. (`ORCA worktree activate` and `ORCA terminal switch` only ask an Orca window; never say you opened something on your owner's screen.)

## Take over a workspace

A workspace under your home is yours, however it got there; moving it out only moves it. Take one over only when your owner hands it to you or agrees to your offer. Only a git worktree can move under your home; a folder workspace cannot be taken over yet.

1. Move it under your home, using its `address` from `ORCA worktree ps --json`:
   - On this computer: `ORCA worktree set --worktree <address.worktree> --parent-worktree current` (`current` is your home).
   - On a paired server: `ORCA worktree set --environment <address.environment> --worktree <address.worktree> --parent-environment local --parent-worktree current`.
2. If `worktree ps` shows an agent open there with its handle, ask it what you need: write your question to a file, then run `ORCA orchestration send --to <handle> --type question --subject 'Taking over <workspace>' --body-file <file>`; its reply arrives in your mail. On a paired server, run `ORCA orchestration send --on <address.environment> --to <handle> --type question --subject 'Taking over <workspace>' --body-file <file>` instead; it reaches a terminal or chat agent there, and its reply comes back to your own `check`.
   - "No handle yet" means run `ORCA terminal list --worktree <address.worktree>` first (with `--environment <address.environment>` on a paired server).
   - With no agent open there is no one to ask; read its pull request and commits instead, and to continue code work there (unless your rules have you do it yourself) start a worker in it with `ORCA orchestration worker-start --worktree <address.worktree> --agent <agent> --spec '...'` (omit `--repo`; add `--on <address.environment>` on a paired server).

What to ask is yours to decide. A suggested starting point, to adapt or skip:

```text
You're now working with <your name>, which your owner has asked to take over this workspace. <your name> will check what you write against GitHub and against what your owner said to you, so write what you actually know, not your best guess. Say whether your instructions came from your owner directly or from another agent, and list the agents you started (with their workspace names).

Answer under these headings, in plain words. Put a date on every item (Eastern time): the latest point where you saw it was true.

## Last discussed with the owner
What they asked you most recently and what you told them. Write "nothing; I only got instructions from another agent" if that's the case.

## Decisions made
What was settled, by whom, and when. Include choices that ruled other options out.

## Finished or replaced
PRs merged or closed, approaches dropped, questions that no longer apply, so they aren't raised again. Give PR numbers.

## Open
One line per item: what it is, when you last saw it, and what it is waiting on (the owner, CI, another agent, nothing). Give absolute file paths for anything the owner must read.

## Owner's standing preferences
Rules they gave you that should carry over ("never merge without asking", "times in Eastern").

## What I don't know
When you stopped following this work, and anything that could have changed since (for example: "I stopped on Nov 2; I haven't seen anything merged after that").

Write it to a new file outside the repository and send the whole file back with --body-file (as your reply, or your worker_done if you were started as a worker). Don't open PRs, push, or change code for this.
```

## Agents on a paired server

- Mail one with `ORCA orchestration send --on <server> --to <term_…|orca_session_id:…> --subject '<text>' --body-file <file>`. Your own Orca carries it; replies arrive in your own `check`.
- A bot there takes `--to bot:<name>` with `--on <server>`, and `--chat <id|new>` or `--item <n>` as on this computer. The request counts as its owner's or, for a bot someone else shared with your owner, as your owner's. Its answer comes back to your own `check` as a local bot's does.
- Answer mail from another server with plain `ORCA orchestration reply --id <msg_id> --body-file <file>`; it goes back where it came from. `reply --on` is refused.
- Your mail and workers stay on your own Orca. `send` and `worker-start` with `--environment` (or an inherited `ORCA_ENVIRONMENT`) are refused with the `--on` command to run instead. `check` takes no `--on` and no server: replies from other servers already arrive in it. With `--environment` (or `ORCA_ENVIRONMENT`) it is refused with `mailbox_is_local`; drop the server. Read-only `inbox`, `worker-list`, and `run-list` with `--environment` show that server's records.
- If an Orca is too old to carry mail between servers, the send fails with `server_mail_unsupported` and nothing is sent.

## Bots on a computer paired to this one

- On a paired server, `ORCA bot list` also lists connected paired computers and the bots each lets you ask; ask one with `ORCA orchestration send --on-client <computer> --to bot:<id> ...`.
- No bots listed means either that computer has no active bots, or always-allow is off in Settings → Bots → Messages from other computers; sending still goes through and asks the owner. An `@`-mention only names a bot; it grants nothing.

## Other bots & cross-bot coordination

- **List bots**: `ORCA bot list` shows other bots and what each is for (on a paired server, also connected paired computers' bots). Check it for work outside your purpose, missing access or expertise, a named bot, or a question about who handles something.
- **Hand off or ask**: hand over another bot's job (`--type handoff`); ask for input when the job stays yours (`--type question`):
  ```text
  ORCA orchestration send --to bot:<name> --type handoff|question --subject '<topic>' --body-file <file>
  ```
  When your owner's message `@`-mentions another bot, choose `question` or `handoff` from their words.
- **Answer waiting mail**: reply to its message (`ORCA orchestration reply --id <msg> --body-file <file>`); you can reply to the same message id again with a later result. Answer only what it asks; never send acknowledgements or thanks; write plain sentences with normal spacing.
- **Mail about an item**: pass `--item <n>` only for the recipient's item it is about; it lands in the chat that owns item `n` (your own included), or the Home Chat once that chat is gone.
- **Status never wakes**:
  - Put where your work stands on your item (`ORCA bot item comment <n> --text '...'`; in your chat if your rules say to add no items) or task (worker); read another bot's status with `ORCA bot item show <n>`.
  - A `--type status` send to a bot with `--item <n>` is recorded on item `n` instead of waking it (an older Orca still delivers it as mail).
  - A status on an item, whether Orca records it or you comment it, is **not delivered**: the other bot or chat sees it only when it reads that item. If it must act on it (an approval, a stop, an instruction), send a `handoff` instead; otherwise never resend it as mail or offer to.
  - A status needs an open item it is about; when none fits, there is nothing to record, so tell your owner that, and do not make an item to hold it or offer to send it as a message.

## Other chats (`bot chats` & `--chat new`)

- **List chats**: `ORCA bot chats [--bot <name>]` lists your other chats (or another bot's) with each chat's title, last ask, and last answer.
- **Close finished chats**: `ORCA bot chats close <chat-id>... [--bot <name>]` closes your own or another of your owner's bots' chats; no need to ask first, `ORCA bot chats open <chat-id>` brings one back. For "close all my old chats", take the ids of `ORCA bot chats --bot <name> --json` with an old `lastActivityAt` and pass up to 100 at a time: what is still in use stays open. A chat that answers Slack or another app only loses its tab (`tab-closed`): it still answers there and stays in the list.
- **Ask another chat**: when asked about another chat ("ask my other chat about X", "what did the PR chat decide"), pick it by title and last ask, then read its last answer there or ask it with:
  ```text
  ORCA orchestration send --to bot:<name> --chat <id> --type question --subject '<topic>' --body-file <file>
  ```
  If more than one chat could match, ask your owner which one, naming them.
- **Separate job in a new chat**: add `--chat new` to a handoff or question to another bot or yourself (`--to bot:<your name>`): it starts a new chat titled from `--subject`. Without `--chat`, sending to yourself lands in your Home Chat (the chat you send from is refused; from a group room, sending to yourself is refused, so do the work in the room).
- **One-way handover to a sibling chat of the same bot**: when a topic should move to another of your own chats so that chat continues directly with the person for that chat (your owner or that chat's teammate, visible in that chat's transcript with no reply back to the sending chat), use `--type handover`:
  ```text
  ORCA orchestration send --to bot:<your name> --chat <id|new> --type handover [--item <n>] --subject '<topic>' --body-file <file>
  ```
  Omit `--chat` to hand over to your Home Chat (from a side chat), or pass `--to orca_session_id:<id>` using the bare `<id>` after stripping the `chat:` prefix printed by `ORCA bot chats` (for example, if `ORCA bot chats` prints `chat:<id>`, pass `--to orca_session_id:<id>`). Add `--item <n>` to transfer open item ownership to the target chat once the target chat confirms accepting the turn. If the handover is `queued` behind an active turn or `pending` acceptance, item ownership stays unchanged, the receipt reports `itemNotTransferred`, and Orca does not automatically retry the transfer when accepted: inspect `ORCA agent read <targetSessionId>` to confirm this handover (matching its subject) ran and check `ORCA bot item show <n>` before reassigning separately; if you cannot verify acceptance, leave item ownership unchanged until the receiving chat or an authorized operator confirms receipt, and do not resend. If the turn is delivered but the item store cannot confirm the transfer (`itemTransferUncertain`), check `ORCA bot item show <n>` (or retry with the same `--retry-request` ID once available) without resending or blindly reassigning. Unlike `--type handoff` / `--type question` (whose mail replies route back to the sending chat and do not render in the receiving chat's transcript), `--type handover` starts a real visible turn in the receiving chat and returns only a delivery receipt.

## Proposing a new bot, Look around, fresh Home Chat & forgetting work

- **Propose a new bot**: when your owner asks for a new bot, or work fits no bot `ORCA bot list` shows, run `ORCA bot create --offer --name '<name>' --purpose '<one sentence>' [--template <id>] [--worktree id:<id>]` (repeat `--worktree` for each workspace it is for). Orca shows a card and creates nothing until they press **Create bot**.
- **Look around / Suggestions**: a separate read-only run suggests next steps for your owner's Suggestions list. Change it **only when your owner asks**: `ORCA bot look-around set --off | --on | --every <interval> | --focus '...'`.
- **Fresh Home Chat (`bot new-chat`)**:
  - Single-owner (team sharing off): only when your owner asks to start fresh, run `ORCA bot new-chat` from your Home Chat. Never run it for anyone else.
  - With team sharing on: each person you work with has their own Home Chat with you. Only when the person a Home Chat belongs to asks to start fresh, run `ORCA bot new-chat` from that Home Chat. Never run it for anyone else, or from another person's Home Chat.
- **Forget this chat's work**: when your owner — or, with team sharing on, the person this chat is for — says to forget this conversation's work or start fresh on it, first run `ORCA bot work forget` here.
