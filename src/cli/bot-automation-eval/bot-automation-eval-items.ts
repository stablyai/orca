// The bot's items on the stand-in host: `bot item show|list` read the seeded state, and `bot item set`
// writes back to it, so a later read sees the change. Its checks are a subset of the host's
// (src/main/bots/bot-items-edits.ts): enough for the CLI calls evals make, not a model of the host.
import { z } from 'zod'
import { BOT_ITEM_STATUSES, type BotItem } from '../../shared/bots/bot-items'
import {
  BotItemAskSchema,
  botItemAskText,
  botItemQuestionShape
} from '../../shared/bots/bot-item-ask'
import { BOTS_ITEM_SET_VERSION_RUNTIME_CAPABILITY } from '../../shared/bots/bot-item-version-capability'
import { RuntimeClientError } from '../runtime/connection/types'
import type { EvalHostState, EvalItem } from './bot-automation-eval-host'
import type { StandInIo } from '../bot-orchestration-eval/bot-orchestration-eval-orca'

const HOME_CHAT: BotItem['chat'] = { id: 'chat-home', kind: 'home', title: null }

function seededItem(state: EvalHostState, ref: unknown): EvalItem {
  const number = Number(String(ref).replace(/^#/, ''))
  const seeded = state.items?.find((entry) => entry.number === number)
  if (!seeded) {
    throw new RuntimeClientError('not_found', `There is no item ${number}.`)
  }
  return seeded
}

export function evalItem(state: EvalHostState, ref: unknown): BotItem {
  const seeded = seededItem(state, ref)
  const bot = state.bots[0]!
  const version = seeded.version ?? 1
  return {
    uid: `item-${seeded.number}`,
    number: seeded.number,
    owner: { botId: bot.id, name: bot.name },
    title: seeded.title,
    description: seeded.description ?? null,
    doneMeans: null,
    status: seeded.status ?? 'working',
    chat: seeded.chat ?? HOME_CHAT,
    madeBy: null,
    question: seeded.ask
      ? {
          eventId: `e${version}`,
          text: botItemAskText(seeded.ask),
          decisions: botItemQuestionShape({ ask: seeded.ask }).decisions
        }
      : null,
    closeNote: null,
    wait: null,
    links: seeded.links ?? [],
    version,
    lastEventId: `e${version}`,
    othersLastEventId: 'e1',
    snoozedUntil: null,
    lastActivityAt: 0,
    createdAt: 0,
    updatedAt: 0,
    closedAt: null
  }
}

// The version check and the --ask/--status pairing, worded as assertBotItemVersion and
// assertBotItemSetInput word them.
function setItem(state: EvalHostState, params: Record<string, unknown>): EvalItem {
  const seeded = seededItem(state, params.item)
  const version = seeded.version ?? 1
  const status =
    params.status === undefined ? undefined : z.enum(BOT_ITEM_STATUSES).parse(params.status)
  if (params.ask !== undefined && status !== 'needs_you') {
    throw new RuntimeClientError('invalid_argument', '--ask goes with --status needs-you.')
  }
  const ask = params.ask === undefined ? undefined : BotItemAskSchema.safeParse(params.ask)
  if (ask && !ask.success) {
    throw new RuntimeClientError('invalid_argument', ask.error.issues[0]?.message ?? 'Invalid ask.')
  }
  if (typeof params.expectedVersion === 'number' && params.expectedVersion !== version) {
    throw new RuntimeClientError(
      'item_changed',
      `Item ${seeded.number} changed since you looked. Read it with \`orca bot item show ${seeded.number}\` and decide whether your update still applies.`
    )
  }
  // A status move replaces the question: Needs you carries the new ask (or none), any other clears it.
  const { ask: _replaced, ...rest } = seeded
  const nextAsk = status === undefined ? seeded.ask : ask?.data
  return {
    ...rest,
    ...(typeof params.title === 'string' ? { title: params.title } : {}),
    ...(status ? { status } : {}),
    ...(nextAsk ? { ask: nextAsk } : {}),
    version: version + 1
  }
}

/** Undefined when the scenario seeds no items, or for any other method. */
export function serveItems(
  state: EvalHostState,
  method: string,
  params: Record<string, unknown>,
  io: StandInIo
): unknown {
  if (!state.items) {
    return undefined
  }
  switch (method) {
    // What the CLI's version preflight reads before `set --expected-version`.
    case 'status.get':
      return { capabilities: [BOTS_ITEM_SET_VERSION_RUNTIME_CAPABILITY] }
    case 'bots.items.show':
      return { item: evalItem(state, params.item), events: [] }
    case 'bots.items.list':
      return {
        botId: state.bots[0]!.id,
        botName: state.bots[0]!.name,
        items: state.items.map((entry) => evalItem(state, entry.number)),
        counts: { working: state.items.length }
      }
    case 'bots.items.set': {
      const next = setItem(state, params)
      const saved = {
        ...state,
        items: state.items.map((entry) => (entry.number === next.number ? next : entry))
      }
      io.save(saved)
      io.record({
        kind: 'write',
        method,
        params,
        result: { item: next.number, status: next.status ?? 'working', version: next.version }
      })
      return { item: evalItem(saved, next.number), eventId: `e${next.version}` }
    }
    default:
      return undefined
  }
}
