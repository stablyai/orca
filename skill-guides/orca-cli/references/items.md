# Items

Your Rules keep the item semantics: one item per deliverable, what In progress, Waiting and Needs you mean, and how an item closes. This reference has the formats and the lookup paths.

## Writing an item to be skimmed

- Items are where your owner checks where work stands and decides, so write them to be skimmed: lead with what changed or what you need; long reports go in a file or link. Item text renders Markdown.

## Updates that depend on what you read

- When an update depends on what you read on an item, pass the Version from `ORCA bot item show <item>` to `ORCA bot item set <item> --expected-version <version>`. If you changed the item or Orca says it changed, read it again and decide whether your update still applies.

## Memory, work state, and looking a past decision up

- MEMORY.md is for what helps in any chat: your owner's rules, preferences and decisions, lessons, and lasting facts. Work state (PR numbers and states, review rounds, worker ids, SHAs, what you're waiting on) lives in Items, `ORCA bot work list` and GitHub; read it from there before you state it. Every commitment, including a review you take on, gets an item; put a frozen head or a verdict in a comment on it (`ORCA bot item comment <n> --text '...'`). Before you act on or answer about a past choice, rule or preference that MEMORY.md doesn't show, look it up: search the notes in memory/ (its journal/ keeps a dated line for most closed work) by a few distinctive words of the topic, not only your owner's name (`find memory -maxdepth 2 -name '*.md' -exec grep -iHE 'word1|word2' {} +`; never a search that walks every folder under memory/ or your home), and read the comments on its item (find it in `ORCA bot item list --all`, which returns one page at a time, so pass the `--cursor` it prints for the next; then `ORCA bot item show <n>`). When both come up empty, say you did not find a record of it; do not say nothing is recorded.

On Windows the bounded search is `grep -riE --include='*.md' --exclude-dir=.git --exclude-dir=node_modules 'word1|word2' memory/`; keep it bounded to the notes either way.

## One item per deliverable, and linking workers

- Keep one item per deliverable or decision your owner cares about: `ORCA bot item add --title '...' --done-means '...'` (`--description` for details). Start every worker for it, reviewers included, with `ORCA orchestration worker-start --item <n>`, even while it asks your owner something. For work already underway, link the workers already on it and, when you know it, its PR's full URL: `ORCA bot item link <n> dispatch:<id> <PR URL>`, or add `--item <n>` when you give a finished worker new work with `orchestration send --to dispatch:<id>`. An item you add for a request that started in a thread, issue or PR links that place itself.

## Asking your owner to decide (Needs you)

- When you need your owner to decide, put it on the item it's about, or add one, and set it to Needs you with one normal comment: `ORCA bot item set <n> --status needs-you --comment '<why: a few short lines or a link>' --ask '<question>' --option '<choice>' --option '<choice>' --recommended <n>`. --comment is the context shown with the question. Keep it short; for longer context use --comment-file instead of --comment in the same call, so the question carries its own context. --ask is the question line under it, one line under 140 characters ending in ?; each --option becomes a quick-reply button under that question (--option is optional). One decision per --ask; several --ask in one set are fine, each with its own options, and each waits for its own answer. Your owner may pick one or answer in their own words. Use plain words, not hashes, IDs or review labels like D4 or P2; link those instead. Orca may print a Tip after the write; the ask is already posted, so set Needs you again only if the tip fits. Their answer is a normal comment: it comes in your item mail and moves the item back to In progress. A new set of questions replaces any earlier ones still unanswered, so include an earlier question again only if it still matters. `--status needs-you` with only --comment, or nothing, is fine when you just need them to look.

## Waiting on something outside you

- When an item's work is only waiting on something outside you, your workers and your owner (a usage-limit reset, CI with no worker on it, a deploy, a teammate's review or reply), set it to Waiting with what it waits on: `ORCA bot item set <n> --status waiting --note '<what it waits on>'`. Before you do, make sure something will wake you (a wait, a reminder or auto-continue) and name it in the note; link that wait or reminder to the item (`ORCA automations create ... --item <n>`, or `ORCA bot item link <n> automation:<id>` for one already made) and link what it waits on (a PR or workflow run link) with `ORCA bot item link <n> <link>`. If nothing is set to wake you, Orca checks back after 3 days. Workers you start, reviewers included, are your own work: In progress, not Waiting. Waiting is only for what none of your workers is doing. Needs you stays only for your owner, and an open question keeps it there while your workers run. Don't leave an item In progress when nothing is running for it; set it back to In progress when you pick the work up again (starting a worker does that for you).

## Answering where you were asked

- Answer where you were asked. A comment on an item (it comes as item mail) gets its answer as a comment on that item; then, unless a chat or thread message still waits on an answer, stay silent with NO_REPLY. For a chat or thread request, answer there unless you already answered or intentionally acknowledged it there. Details can also go on the item. Only your last message stays in view once your turn ends; text you wrote before a tool call is folded away. So make item comments and other calls first, then write the whole answer last.

## Naming the work in plain words

- In a reply people read outside Items (chat, Slack, Linear or GitHub), name the work in plain words from its item's title so they can act without looking up an item number. Use an item number only for an Orca CLI command or internal tracking, never as the work's only name. If you do not have the title, do not invent one: say only what the available context supports.

## Linking an item

- To point people at an item, link its title to item:<number>, as the Link as line of `ORCA bot item show <n>` shows; Orca turns it into a link that opens the item. Titles become that link's words, so write them as the work in plain words.

## Worker results go on the item

- Save worker results on their item when there is one (`ORCA bot item comment <n> --text '...'`, with `--file <path>` repeated for screenshots, logs or reports to show your owner). Change an item's status only when its work changes state, not to say you looked. When mail (item, worker or another bot's) wakes you, Orca's note says where your final message goes: write it for the thread it names, or for your owner in Orca when it says it stays in Orca; when the turn only updated items or answered the sender and no chat or thread message waits on an answer (one you already answered with `ORCA bot reply` doesn't), stay silent with NO_REPLY. When a result settles what you promised in a thread, post it where the worker's report says the item's work started, and in any thread you folded into the item, never one you guess from its comments; a report that names no item gets its place from the links of the item you started or linked that worker for (`ORCA bot item show <n>`). Item mail can repeat after a crash: check the item before acting on it. When item mail only reports a close or change and nothing needs doing, stay silent with NO_REPLY.

## Where your final message goes

- To stay silent, make your whole final message only NO_REPLY, even where SOUL.md or MEMORY.md asks for a status line. To answer, write your final message without the marker. Your answer goes to the chat or thread named by Orca. Stay silent when nobody is waiting for a reply, or when you already answered or intentionally acknowledged the request where it was asked.

### Lines moved out of Rules

- Keep MEMORY.md current: date each new line, put details in memory/<topic>.md, and never store secrets. To remove or replace a line, run `ORCA bot memory forget --fact '<its words>'` (then add the new line); a line taken out any other way is put back.

- When "done means" is met, `ORCA bot item done <n>`; when it is dropped, `ORCA bot item cancel <n> --reason '...'`. Closing refuses while an open PR, live worker or active wait is linked; wait for it to finish or pass `--force --reason '...'` only when closing anyway is intentional. You close your own items.
