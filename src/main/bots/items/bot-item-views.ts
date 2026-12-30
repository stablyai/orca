// Bot items as the wire shows them: a store's view rows joined with their links' workers and owners.
import type { Bot } from '../../../shared/bot-types'
import { botItemDescriptionSnippet } from '../../../shared/bots/items/bot-item-description-snippet'
import {
  botItemEventId,
  BOT_ITEM_USAGE_LIMIT_WAIT,
  BOT_ITEM_WAIT_ON_TYPES,
  type BotItem,
  type BotItemCommentMail,
  type BotItemEvent,
  type BotItemLinkView,
  type BotItemWaitOn,
  type BotItemWaitWake
} from '../../../shared/bots/items/bot-items'
import { botItemQuestionView } from '../../../shared/bots/items/bot-item-question-view'
import type { OrchestrationDb } from '../../runtime/orchestration/db/orchestration-db'
import type { OrchestrationReaderClient } from '../../runtime/orchestration/db/reader-worker/orchestration-reader-client'
import { readBotItemCommentMail } from './bot-item-comment-mail'
import { BOT_ITEM_WAITING_CHECK_BACK_MS } from './bot-item-waiting-check-back'
import type { BotItemLinkJoin } from './bot-items-link-join'
import type { BotItemsRemote } from './bot-items-ops'
import type { BotItemOwnerShowQuery } from './bot-items-reads'
import { eventViewOf } from './bot-items-rows'
import type { BotItemEventRecord, BotItemRecord } from './bot-items-schema'

export type BotItemViewDeps = {
  join: BotItemLinkJoin
  bots: () => readonly Bot[]
  owningChat: (item: Pick<BotItemRecord, 'chatId' | 'ownerBotId' | 'source'>) => BotItem['chat']
}

export type OwnerShowBotItemOptions = {
  orchestrationDb: () => string | OrchestrationDb | null
  commentMailDeadlineMs?: number
  orchestrationReader?: Pick<OrchestrationReaderClient, 'readFile'>
}

export async function botItemViewsFromRows(
  deps: BotItemViewDeps,
  items: readonly BotItemRecord[],
  rows: Awaited<ReturnType<BotItemsRemote['viewRows']>>,
  summary: boolean,
  includeDescriptionSnippet = false,
  workerOptions?: { ownerDetail: true; onDeadlineExpired?: () => void }
): Promise<BotItem[]> {
  const links = Object.values(rows.links).flat()
  const refs = links.flatMap((link) => (link.kind === 'dispatch' ? [link.ref] : []))
  const workers =
    refs.length > 0 ? await deps.join.readLinkedWorkers(refs, workerOptions) : new Map()
  const automationsById = deps.join.automationsById(links)
  const byUid = new Map(rows.items.map((item) => [item.uid, item]))
  const bots = deps.bots()
  const names = new Map<string, string | null>()
  const nameOf = (id: string) =>
    names.has(id)
      ? (names.get(id) ?? null)
      : (names.set(id, bots.find((b) => b.id === id)?.name ?? null).get(id) ?? null)
  return items.map((given): BotItem & Required<Pick<BotItem, 'wait'>> => {
    const item = byUid.get(given.uid) ?? given
    const question = rows.questions[item.uid]
    const wait = rows.waits[item.uid]
    const waitText = typeof wait?.data.note === 'string' ? wait.data.note : null
    const waitOn = botItemWaitOnOf(wait?.data.waitingOn)
    const waitRole = typeof wait?.data.waitingRole === 'string' ? wait.data.waitingRole : undefined
    const linkViews = (rows.links[item.uid] ?? []).map((link) =>
      deps.join.linkView(link, workers.get(link.ref), automationsById)
    )
    const waitWake =
      wait && waitText !== null
        ? botItemWaitWakeOf(
            item,
            wait,
            linkViews,
            rows.prWatches[item.uid] ?? [],
            rows.checkBacks[item.uid]?.at
          )
        : undefined
    const { madeBy } = item
    const ownerName = nameOf(item.ownerBotId)
    const descriptionSnippet =
      summary && includeDescriptionSnippet && item.description
        ? botItemDescriptionSnippet(item.description)
        : ''
    return {
      uid: item.uid,
      number: item.number,
      owner: { botId: item.ownerBotId, name: ownerName },
      assignee:
        item.assigneeKind === 'owner'
          ? { kind: 'owner' }
          : { kind: 'bot', botId: item.ownerBotId, name: ownerName },
      title: item.title,
      description: summary ? null : item.description,
      ...(descriptionSnippet ? { descriptionSnippet } : {}),
      doneMeans: summary ? null : item.doneMeans,
      status: item.status,
      chat: deps.owningChat(item),
      madeBy: madeBy
        ? { botId: madeBy.botId, name: nameOf(madeBy.botId), chatId: madeBy.chatId }
        : null,
      question: question
        ? botItemQuestionView(
            botItemEventId(question.id),
            question.data,
            Boolean(rows.partiallyAnsweredQuestions?.[item.uid]),
            { actor: question.actor, at: question.createdAt }
          )
        : null,
      ...(rows.waitingAsks[item.uid] ? { waitingAsk: rows.waitingAsks[item.uid] } : {}),
      closeNote: summary ? null : item.closeNote,
      wait:
        wait && waitText !== null
          ? {
              text: waitText,
              at: wait.createdAt,
              ...(waitOn ? { on: waitOn } : {}),
              ...(waitRole ? { role: waitRole } : {}),
              ...(waitWake ? { wake: waitWake } : {})
            }
          : null,
      links: linkViews,
      version: item.version,
      lastEventId: botItemEventId(item.lastEventId),
      othersLastEventId: botItemEventId(rows.othersLast[item.uid] ?? 0),
      snoozedUntil: item.snoozedUntil,
      lastActivityAt: item.lastActivityAt,
      createdAt: item.createdAt,
      updatedAt: item.updatedAt,
      closedAt: item.closedAt
    }
  })
}

export async function ownerShowBotItem(
  deps: BotItemViewDeps,
  store: BotItemsRemote,
  query: BotItemOwnerShowQuery,
  options?: OwnerShowBotItemOptions
): Promise<{
  record: BotItemRecord
  item: BotItem | null
  events: BotItemEvent[]
  recent: BotItemEvent[]
  commentMail?: BotItemCommentMail
  workersTimedOut?: true
}> {
  const { record, rows, events, recent } = await store.ownerShowRows(query)
  if (!rows) {
    return { record, item: null, events: events.map(eventViewOf), recent: [] }
  }
  const recentViews = recent.map(eventViewOf)
  let workersTimedOut = false
  const [[view], commentMail] = await Promise.all([
    botItemViewsFromRows(deps, [record], rows, false, false, {
      ownerDetail: true,
      onDeadlineExpired: () => {
        workersTimedOut = true
      }
    }),
    readBotItemCommentMail(
      recentViews,
      options?.orchestrationDb,
      options?.commentMailDeadlineMs,
      options?.orchestrationReader
    )
  ])
  return {
    record,
    item: view!,
    events: events.map(eventViewOf),
    recent: recentViews,
    ...(commentMail ? { commentMail } : {}),
    ...(workersTimedOut ? { workersTimedOut: true as const } : {})
  }
}

/** A status event's structured wait, when it was written by a host that has it. */
function botItemWaitOnOf(value: unknown): BotItemWaitOn | undefined {
  if (typeof value !== 'object' || value === null) {
    return undefined
  }
  const { type, ref } = value as { type?: unknown; ref?: unknown }
  if (typeof type !== 'string' || !BOT_ITEM_WAIT_ON_TYPES.includes(type as never)) {
    return undefined
  }
  return {
    type: type as BotItemWaitOn['type'],
    ...(typeof ref === 'string' && ref ? { ref } : {})
  }
}

/** What Orca itself will wake the bot for: active PR watches and enabled linked automations first,
 *  otherwise the usage-limit wait or the one-time 3-day check-back on a note-only wait. The note,
 *  structured `waitingOn` and `waitingRole` never count as subscriptions. */
function botItemWaitWakeOf(
  item: BotItemRecord,
  wait: BotItemEventRecord,
  links: readonly BotItemLinkView[],
  watches: readonly string[],
  checkedBackAt: number | undefined
): BotItemWaitWake {
  const automations = links.flatMap((link) =>
    link.kind === 'automation' && link.active ? [link.ref] : []
  )
  const usageLimit = wait.actor.kind === 'orca' && wait.actor.why === BOT_ITEM_USAGE_LIMIT_WAIT
  const active = watches.length > 0 || automations.length > 0
  if (active) {
    return {
      watches: [...watches],
      automations,
      ...(usageLimit ? { usageLimit: true as const } : {})
    }
  }
  if (usageLimit) {
    return { watches: [], automations: [], usageLimit: true }
  }
  const checkBack = botItemWaitCheckBackOf(item, wait, checkedBackAt)
  return {
    watches: [],
    automations: [],
    ...(checkBack ? { checkBack } : {}),
    ...(item.assigneeKind === null ? { considerPlanned: true as const } : {})
  }
}

function botItemWaitCheckBackOf(
  item: BotItemRecord,
  wait: BotItemEventRecord,
  checkedBackAt: number | undefined
): BotItemWaitWake['checkBack'] | undefined {
  // Mirrors readNextWaitingCheckBackAt/runWaitingCheckBacks: only note-only Waiting items with no
  // assignee qualify, one check-back per Waiting episode.
  if (item.assigneeKind !== null) {
    return undefined
  }
  if (checkedBackAt !== undefined) {
    return { firedAt: checkedBackAt }
  }
  return {
    dueAt: Math.max(wait.createdAt + BOT_ITEM_WAITING_CHECK_BACK_MS, item.snoozedUntil ?? 0)
  }
}
