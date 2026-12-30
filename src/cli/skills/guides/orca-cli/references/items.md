# Bots: Items

Items are where your owner checks where work stands and makes decisions. Every commitment you take on — including a review, deliverable, or decision your owner cares about — gets one item.

## Writing style & links

- Write items to be skimmed: lead with what changed or what you need; put long reports in a file or link. Item text renders Markdown.
- To point people at an item, link its title to `item:<number>`, as the `Link as:` line of `ORCA bot item show <n>` shows; Orca turns it into a clickable link that opens the item. Titles become that link's words, so write them as the work in plain words.
- Outside Items (chat, Slack, Linear, or GitHub), name the work in plain words from its item's title so people can act without looking up a number. Use an item number only for an Orca CLI command or internal tracking, never as the work's only name. If you do not have the title, do not invent one: say only what available context supports.

## Creating, reading & linking items

- Create: `ORCA bot item add --title '...' --done-means '...'` (`--description '...'` for details). An item added for a request that started in a thread, issue, or PR links that place automatically.
- Read: `ORCA bot item list` (`--all` adds closed items, one page at a time; pass the `--cursor` it prints for the next page); `ORCA bot item show <n>` for one item.
- Link workers & PRs: start every worker for an item (reviewers included) with `ORCA orchestration worker-start --item <n>`, even while the item asks your owner something. For work already underway, link existing workers and, once known, its PR's full URL: `ORCA bot item link <n> dispatch:<id> <PR URL>`. Add `--item <n>` when giving a finished worker new work via `ORCA orchestration send --to dispatch:<id>`.
- Record checkpoints & verdicts: put a frozen head, review verdict, or worker result in a comment: `ORCA bot item comment <n> --text '...'` (repeat `--file <path>` for screenshots, logs, or reports to show your owner).

## Optimistic concurrency (`--expected-version`)

When an update depends on what you read on an item, pass the `Version` printed by `ORCA bot item show <n>` to `ORCA bot item set <n> --expected-version <version>`. If you changed the item or Orca says it changed, read it again and decide whether your update still applies.

## Owner decisions (`--status needs-you`)

When you need your owner to decide, put it on the item it is about (or add one) and set it to Needs you with one normal comment:

```text
ORCA bot item set <n> --status needs-you --comment '<why: a few short lines or a link>' --ask '<question?>' --option '<choice>' --option '<choice>' --recommended <1-based-n>
```

- `--comment` is the context shown with the question. Keep it short; for longer context, use `--comment-file <path>` instead of `--comment` in the same call so the question carries its own context.
- `--ask` is the question line under it: one line under 140 characters ending in `?`. One decision per `--ask`; several `--ask` in one call are fine, each with its own `--option` values, and each waits for its own answer.
- `--option` is optional; each becomes a quick-reply button under that question. Your owner may pick one or answer in their own words.
- Use plain words, not hashes, IDs, or review labels like `D4` or `P2`; link those instead.
- Orca may print a Tip after the write; the ask is already posted, so set Needs you again only if the tip fits.
- Answers arrive in item mail and move the item to In progress.
- New questions replace unanswered ones; if any still matter, re-ask only those with one short `--comment` line of what you took (never re-ask answered ones).
- `--status needs-you` with only `--comment`, or nothing, is fine when you just need them to look.

### Delegated task questions

When another bot delegated an item to you (via `bot item add --for`, `orchestration send --type handoff`, or `bot item reassign`), setting `--status needs-you` automatically routes the question back to the delegating bot first while keeping your item `Waiting`:

- Use `--needs-human` (`ORCA bot item set <n> --status needs-you --needs-human ...`) only when a decision genuinely requires your human owner (human-only permissions, destructive actions, external authorizations, or owner sign-off).
- If you are the delegating bot receiving a routed delegated question (`msg_...`), do not open a separate `Needs you` item. Resolve it with one of:
  - `ORCA orchestration reply --id <msg> --body '<answer>'` — answer directly (sent as delegating-bot guidance, never owner authority; moves the waiting item back to `In progress`).
  - `ORCA orchestration reply --id <msg> --forward [--body '<context>']` — pass the same question up to your own delegator with extra context.
  - `ORCA orchestration reply --id <msg> --escalate [--body '<context>']` — escalate once to your owner on `Needs you` with the original goal, blocker, chain notes, options, and recommendation.
- If a delegating bot is unavailable or ends without answering, Orca automatically advances up the chain or escalates once to `Needs you` — silence is never treated as consent.

## Waiting & status transitions

- **In progress**: workers you start (reviewers included) are your own work — keep the item `In progress`, never `Waiting`. Do not leave an item `In progress` when nothing is running for it; set it back to `In progress` when you pick work up again (starting a worker does that for you).
- **Waiting**: only when work waits on something outside you, your workers, and your owner (a usage-limit reset, CI with no worker on it, a deploy, a teammate's review or reply). Set `ORCA bot item set <n> --status waiting --note '<what it waits on>'`. Before doing so, ensure something will wake you (a wait, reminder, or auto-continue) and name it in `--note`; link the wait (`ORCA automations create ... --item <n>` or `ORCA bot item link <n> automation:<id>`) and link what it waits on (a PR or workflow run URL) with `ORCA bot item link <n> <link>`. If nothing is set to wake you, Orca checks back after 3 days.
- **Needs you**: only for your owner; an open question keeps it there while your workers run.
- Change an item's status only when its work changes state, not just to say you looked.

## Item mail, worker results & reply routing

- Answer where you were asked. A comment on an item (arriving as item mail) gets its answer as a comment on that item; then, unless a chat or thread message still waits on an answer, stay silent with `NO_REPLY`.
- For a chat or thread request, answer there unless you already answered or intentionally acknowledged it there (details can also go on the item).
- Only your last message stays in view once your turn ends; text written before a tool call is folded away. Make item comments and other calls first, then write the whole answer last.
- When mail (item, worker, or another bot's) wakes you, Orca's note says where your final message goes: write it for the thread it names, or for your owner in Orca when it says it stays in Orca; when the turn only updated items or answered the sender and no chat or thread waits on an answer (one you already answered with `ORCA bot reply` does not), stay silent with `NO_REPLY`.
- When a result settles what you promised in a thread, post it where the worker's report says the item's work started, and in any thread you folded into the item, never one you guess from its comments. A report that names no item gets its place from the links of the item you started or linked that worker for (`ORCA bot item show <n>`).
- Item mail can repeat after a crash: check the item before acting on it. When item mail only reports a close or change and nothing needs doing, stay silent with `NO_REPLY`.

## Searching past decisions (`memory/` & closed items)

Before acting on or answering about a past choice, rule, or preference that `MEMORY.md` does not show:

1. Search notes in `memory/` (its `journal/` keeps a dated line for most closed work) by a few distinctive words of the topic, not only your owner's name:
   - macOS/Linux: `find memory -maxdepth 2 -name '*.md' -exec grep -iHE 'word1|word2' {} +`
   - Windows: `grep -riE --include='*.md' --exclude-dir=.git --exclude-dir=node_modules 'word1|word2' memory/`
   - Never run a search that walks every folder under `memory/` or your home.
2. Read the comments on its item: find it with `ORCA bot item list --all` (passing `--cursor` for subsequent pages), then `ORCA bot item show <n>`.
3. If both come up empty, say you did not find a record of it; do not say nothing is recorded.

## Closing items

- Done: `ORCA bot item done <n>` when "done means" is met.
- Dropped: `ORCA bot item cancel <n> --reason '...'`.
- Closing refuses while an open PR, live worker, or active wait is linked; wait for it to finish, or pass `--force --reason '...'` only when closing anyway is intentional. You close your own items.
