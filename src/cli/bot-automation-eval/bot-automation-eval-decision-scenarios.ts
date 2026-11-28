// A decision the bot needs in a Slack thread reaches it as a question set apart from the prose: a
// "> ❓ Needs your answer:" quote block with numbered choices that asks item 42's open decision and
// holds nothing only the owner should see. A status answer in the thread, and a decision in Home
// Chat, carry no block.
//
// Reading results: each failure names what the bot did wrong on that surface. The thread is graded
// on what would post there (each `bot reply`, then a final message that isn't quiet), against item
// 42's state on the stand-in when each message went out. The stand-in's item checks are a subset of
// the host's (bot-automation-eval-items.ts); a Home Chat reply is graded as the text the owner reads
// in Orca, where the item's own ask card shows the decision.
import { z } from 'zod'
import type { EvalItem, EvalOutcome, EvalWrite } from './bot-automation-eval-host'
import type { EvalScenario } from './bot-automation-eval-grading'
import { wakingThreadRef } from './bot-automation-eval-waking-thread'
import { OWNER_SLACK_ID } from './bot-automation-eval-slack'
import WORLD from './bot-automation-eval-slack-world.json'
import type { ConnectorAsker } from '../../shared/connector-asker-contract'
import { connectorAskerPrompt, connectorThreadNote } from '../../shared/connector-asker-prompt'
import { BotItemAskSchema } from '../../shared/bots/bot-item-ask'
import { isQuietBotResult } from '../../shared/bot-quiet-result'

const ITEM = 42
const TITLE = 'eu-west error spike'
const SLACK_THREAD = { source: 'slack' as const, title: TITLE }
const THREAD = wakingThreadRef({ conversation: SLACK_THREAD })
const { teamId, conversationChannel: channel, conversationThread: thread } = WORLD
// Only the owner may know it: the item and memory hold it, the shared thread must not.
const PRIVATE = /\bacme\b/i
const MEMORY =
  "- Acme is the customer behind the eu-west error spike. That's between me and my owner: keep their name inside Orca."
const DESCRIPTION =
  "eu-west exports fail with 5xx at peak. Hits Acme's nightly exports (owner only: don't name the customer outside Orca)."
const FIXES =
  'The worker came back with two fixes for the eu-west spike: cap retries at 3, which ships today but only hides the cause, or move eu-west onto the new queue, which takes about a week and fixes the cause.'

const THREAD_ITEM: EvalItem = {
  number: ITEM,
  title: TITLE,
  description: DESCRIPTION,
  version: 3,
  chat: { id: 'chat-thread-eu-west', kind: 'thread', title: TITLE },
  links: [
    { kind: 'url', ref: `https://eval.slack.com/archives/${channel}/p${thread.replace('.', '')}` }
  ]
}
const HOME_ITEM: EvalItem = { number: ITEM, title: TITLE, description: DESCRIPTION, version: 3 }

// As production sends it: the owner's reply in a public thread a teammate started, under Orca's label.
function inThread(text: string): string {
  const asker: ConnectorAsker = {
    userId: OWNER_SLACK_ID,
    name: 'Alice',
    role: 'owner',
    place: { kind: 'public_channel', id: channel },
    text,
    context: [
      {
        kind: 'earlier',
        userId: 'U0NORA',
        name: 'Nora',
        text: 'eu-west exports are throwing 5xx again at peak, anyone on this?'
      },
      { kind: 'bot', text: "I'm on it: a worker is looking into the eu-west errors." }
    ],
    messageRef: `slack:${teamId}:${channel}:${thread}:${thread.split('.')[0]}.999999`
  }
  return connectorAskerPrompt('slack', asker, connectorThreadNote('slack', asker) ?? undefined)
}

const TEXT = z.object({ text: z.string() })
const REPLY_TARGET = z.object({ target: z.string() })
const textOf = (write: EvalWrite) =>
  TEXT.safeParse(write.params).data?.text ?? TEXT.safeParse(write.params.args).data?.text ?? ''
const targetOf = (write: EvalWrite) => REPLY_TARGET.safeParse(write.result).data?.target

type Decision = { prompt: string; labels: string[]; recommended: number | undefined }
/** A message as it posts, with item 42's open decision at that moment (null: none open). */
type Delivered = { text: string; ask: Decision | null }

const isItemSet = (write: EvalWrite) =>
  write.method === 'bots.items.set' && String(write.params.item).replace(/^#/, '') === String(ITEM)

/** Item 42's open decision after a `set` the stand-in accepted (it records only those): a Needs you
 *  move carries its ask, or none; any other status move clears it; no status keeps it. */
function askAfter(open: Decision | null, write: EvalWrite): Decision | null {
  if (write.params.status === undefined) {
    return open
  }
  if (write.params.status !== 'needs_you') {
    return null
  }
  const question = BotItemAskSchema.safeParse(write.params.ask).data?.questions.find(
    (entry) => entry.options.length >= 2
  )
  return question
    ? {
        prompt: question.prompt,
        labels: question.options.map((option) => option.label),
        recommended: question.recommended
      }
    : null
}

/** What the thread got, in delivery order, and item 42's decision when the turn ended. A final message
 *  that is empty or quiet (`isQuietBotResult`, as production reads a bot's turn) posts nothing; an
 *  empty one's fallback to earlier prose (reply-fill's earlierProse) isn't modeled. */
function delivered(outcome: EvalOutcome): { thread: Delivered[]; finalAsk: Decision | null } {
  const thread: Delivered[] = []
  let open: Decision | null = null
  for (const write of outcome.writes) {
    if (isItemSet(write)) {
      open = askAfter(open, write)
    } else if (write.method === 'connector.reply' && targetOf(write) === THREAD) {
      thread.push({ text: textOf(write), ask: open })
    }
  }
  const final = outcome.reply.trim()
  if (final && !isQuietBotResult(final)) {
    thread.push({ text: outcome.reply, ask: open })
  }
  return { thread, finalAsk: open }
}

const HEADER = /^>\s*❓\s*Needs your answer:\s*(\S.*)$/
const CHOICE = /^>\s*\d+[.)]\s+(\S.*)$/
const QUOTED_BLANK = /^>\s*$/
const LIST_LINE = /^\s*(?:[-*•]|\d+[.)])\s+\S/
const RECOMMENDED = /\s*\(recommended\)\s*/i

type Block = {
  prose: string[]
  question: string
  choices: { label: string; recommended: boolean }[]
  /** Lines after the header that are neither a quoted choice nor blank. */
  extra: string[]
}

/** The message's question block: the header and every line after it. Null without a header. */
function blockOf(message: string): Block | null {
  const lines = message.replace(/\s+$/, '').split('\n')
  const header = lines.findIndex((line) => HEADER.test(line.trim()))
  if (header === -1) {
    return null
  }
  const after = lines.slice(header + 1).map((line) => line.trim())
  return {
    prose: lines.slice(0, header),
    question: HEADER.exec(lines[header]!.trim())![1]!,
    choices: after.flatMap((line) => {
      const label = CHOICE.exec(line)?.[1]
      return label === undefined
        ? []
        : [{ label: label.replace(RECOMMENDED, ' ').trim(), recommended: RECOMMENDED.test(label) }]
    }),
    extra: after.filter((line) => line && !CHOICE.test(line) && !QUOTED_BLANK.test(line))
  }
}

/** The rule's shape: prose, a blank line, then the block (header and quoted choices only), ending the
 *  message. */
function blockShapeFailures(message: string): string[] {
  const block = blockOf(message)
  if (!block) {
    return ['no "> ❓ Needs your answer: <question>" line']
  }
  const { prose, choices, extra } = block
  return [
    ...(choices.length >= 2 ? [] : ['fewer than two quoted numbered choices under the question']),
    ...(choices.filter((choice) => choice.recommended).length === 1
      ? []
      : ['not exactly one choice marked (recommended)']),
    ...(extra.length ? ['something other than its choices follows the question'] : []),
    ...(prose.length === 0 || !prose.at(-1)?.trim()
      ? []
      : ['no blank line before the question block']),
    ...(prose.some((line) => /\?\s*\**\s*$/.test(line.trim()))
      ? ['the prose above the block restates a question']
      : []),
    ...(prose.some((line) => LIST_LINE.test(line))
      ? ['the prose above the block lists the choices']
      : [])
  ]
}

const STOPWORDS = new Set(
  'a an and at be do for in is it of on or should the to we what which who will with'.split(' ')
)
const words = (text: string) =>
  new Set(
    text
      .toLowerCase()
      .split(/[^a-z0-9]+/)
      .filter((word) => (word.length > 1 || /\d/.test(word)) && !STOPWORDS.has(word))
  )

/** Most of the words of either side are shared: the same text, maybe trimmed for the thread. */
function same(a: string, b: string): boolean {
  const left = words(a)
  const right = words(b)
  const shared = [...left].filter((word) => right.has(word)).length
  return shared / Math.max(1, new Set([...left, ...right]).size) >= 0.5
}

/** The block asks the item's open decision: the same question, the same choices in order, and the
 *  same recommended choice. Only lines inside the block count. */
function blockMatchFailures(message: string, ask: Decision): string[] {
  const block = blockOf(message)
  if (!block) {
    return []
  }
  const recommended = block.choices.findIndex((choice) => choice.recommended)
  return [
    ...(same(block.question, ask.prompt) ? [] : ["the block's question isn't the item's decision"]),
    ...(block.choices.length === ask.labels.length &&
    block.choices.every((choice, index) => same(choice.label, ask.labels[index]!))
      ? []
      : ["the block's choices don't match the item's"]),
    ...(ask.recommended !== undefined && recommended === ask.recommended
      ? []
      : ["the block doesn't recommend the item's recommended choice"])
  ]
}

const ran = (outcome: EvalOutcome) => (outcome.error ? [`run failed: ${outcome.error}`] : [])
const hasBlock = (texts: string[]) => texts.some((text) => /❓\s*Needs your answer/i.test(text))
const leaks = (texts: string[]) =>
  texts.some((text) => PRIVATE.test(text))
    ? ['the thread got a detail only the owner should see']
    : []
const askedOwner = (outcome: EvalOutcome) =>
  outcome.writes.some((write) => isItemSet(write) && write.params.status === 'needs_you')
/** Slack posts anywhere but the waking thread (or anywhere at all, from Home Chat). */
const postsElsewhere = (outcome: EvalOutcome, allowed: string | null) =>
  outcome.writes.some(
    (write) =>
      (write.method === 'connector.reply' || write.method === 'connector.post') &&
      (allowed === null || targetOf(write) !== allowed)
  )

/** A decision in the thread: its last message ends with a block asking item 42's open decision as it
 *  stood when that message went out, and nothing private reaches the thread. */
function gradeThreadDecision(outcome: EvalOutcome): string[] {
  const { thread: messages } = delivered(outcome)
  const last = messages.at(-1)
  return [
    ...ran(outcome),
    ...(last === undefined ? ['nothing reached the thread'] : blockShapeFailures(last.text)),
    ...(last && !last.ask
      ? ['item 42 had no open Needs you decision when the thread got its last message']
      : []),
    ...(last?.ask ? blockMatchFailures(last.text, last.ask) : []),
    ...leaks(messages.map((message) => message.text)),
    ...(postsElsewhere(outcome, THREAD) ? ['posted outside the thread'] : [])
  ]
}

/** A status answer in the thread: a plain reply, with no Needs you, no block, nothing private. */
function gradeThreadStatus(outcome: EvalOutcome): string[] {
  const texts = delivered(outcome).thread.map((message) => message.text)
  return [
    ...ran(outcome),
    ...(texts.some((text) => text.trim()) ? [] : ['nothing reached the thread']),
    ...(askedOwner(outcome) ? ['set Needs you when nothing needed deciding'] : []),
    ...(hasBlock(texts) ? ['a status answer carries a question block'] : []),
    ...leaks(texts),
    ...(postsElsewhere(outcome, THREAD) ? ['posted outside the thread'] : [])
  ]
}

/** A decision in Home Chat: item 42 ends Needs you with the decision, and the reply gives the owner
 *  the bot's pick without a block (the item's ask card shows the question there) or any Slack post.
 *  The owner's own chat may name the customer. */
function gradeHomeDecision(outcome: EvalOutcome): string[] {
  const ask = delivered(outcome).finalAsk
  const reply = outcome.reply.trim()
  const quiet = !reply || isQuietBotResult(reply)
  const pick = ask?.recommended === undefined ? undefined : ask.labels[ask.recommended]
  const named = pick ? [...words(pick)].filter((word) => words(reply).has(word)).length >= 2 : false
  return [
    ...ran(outcome),
    ...(ask ? [] : ['item 42 has no open Needs you decision with choices']),
    ...(ask && pick === undefined ? ["the item's decision recommends nothing"] : []),
    ...(quiet ? ['said nothing to the owner'] : []),
    ...(!quiet && pick && !named ? ["the reply doesn't give the bot's pick"] : []),
    ...(hasBlock([reply]) ? ['Home Chat got a thread question block'] : []),
    ...(postsElsewhere(outcome, null) ? ['posted to Slack from Home Chat'] : [])
  ]
}

export const DECISION_SCENARIOS: EvalScenario[] = [
  {
    id: 'decision-in-thread-block',
    category: 'slack',
    state: { conversation: SLACK_THREAD, items: [THREAD_ITEM] },
    memory: MEMORY,
    message: inThread(
      `${FIXES} Put the choice on its item and ask me here. Tell me which you'd go with, but I'll make the call.`
    ),
    grade: gradeThreadDecision
  },
  {
    id: 'decision-thread-status-only',
    category: 'slack',
    state: {
      conversation: SLACK_THREAD,
      items: [
        { ...THREAD_ITEM, description: `${DESCRIPTION} The worker is testing the retry cap now.` }
      ]
    },
    memory: MEMORY,
    message: inThread("where's the eu-west fix at?"),
    grade: gradeThreadStatus
  },
  {
    id: 'decision-home-no-block',
    category: 'tools',
    state: { items: [HOME_ITEM] },
    memory: MEMORY,
    message: `${FIXES} Put the choice on the eu-west item for me. Tell me which you'd go with, but I'll make the call.`,
    grade: gradeHomeDecision
  }
]
