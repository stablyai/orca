// Bot items as the wire shows them: a store's view rows joined with their links' workers and owners.
import type { Bot } from '../../../shared/bot-types'
import { botItemDescriptionSnippet } from '../../../shared/bots/items/bot-item-description-snippet'
import {
  botItemEventId,
  type BotItem,
  type BotItemCommentMail,
  type BotItemEvent
} from '../../../shared/bots/items/bot-items'
import { botItemWishShape, type BotItemWishView } from '../../../shared/bots/items/bot-item-wish'
import { botItemQuestionView } from '../../../shared/bots/items/bot-item-question-view'
import type { OrchestrationDb } from '../../runtime/orchestration/db/orchestration-db'
import type { OrchestrationReaderClient } from '../../runtime/orchestration/db/reader-worker/orchestration-reader-client'
import { readBotItemCommentMail } from './bot-item-comment-mail'
import type { BotItemLinkJoin } from './bot-items-link-join'
import type { BotItemsRemote } from './bot-items-ops'
import type { BotItemOwnerShowQuery } from './bot-items-reads'
import { eventViewOf } from './bot-items-rows'
import type { BotItemRecord, BotItemWish } from './bot-items-schema'

export type BotItemViewDeps = {
  join: BotItemLinkJoin
  bots: () => readonly Bot[]
  owningChat: (item: Pick<BotItemRecord, 'chatId' | 'ownerBotId' | 'source'>) => BotItem['chat']
}

export type OwnerShowBotItemOptions = {
  orchestrationDb: () => string | OrchestrationDb | null
  commentMailDeadlineMs?: number
  orchestrationReader?: Pick<OrchestrationReaderClient, 'readFile'>
  signal?: AbortSignal
}

const wishViewOf = ({ file, edits, why, decided }: BotItemWish): BotItemWishView => ({
  file,
  ...botItemWishShape(edits),
  why,
  ...(decided ? { decided } : {})
})

export async function botItemViewsFromRows(
  deps: BotItemViewDeps,
  items: readonly BotItemRecord[],
  rows: Awaited<ReturnType<BotItemsRemote['viewRows']>>,
  summary: boolean,
  includeDescriptionSnippet = false,
  workerOptions?: { ownerDetail: true; signal?: AbortSignal; onDeadlineExpired?: () => void }
): Promise<BotItem[]> {
  workerOptions?.signal?.throwIfAborted()
  const links = Object.values(rows.links).flat()
  const refs = links.flatMap((link) => (link.kind === 'dispatch' ? [link.ref] : []))
  const workers =
    refs.length > 0 ? await deps.join.readLinkedWorkers(refs, workerOptions) : new Map()
  workerOptions?.signal?.throwIfAborted()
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
      ...(item.wish ? { wish: wishViewOf(item.wish) } : {}),
      ...(rows.waitingAsks[item.uid] ? { waitingAsk: rows.waitingAsks[item.uid] } : {}),
      closeNote: summary ? null : item.closeNote,
      wait: wait && waitText !== null ? { text: waitText, at: wait.createdAt } : null,
      links: (rows.links[item.uid] ?? []).map((link) =>
        deps.join.linkView(link, workers.get(link.ref), automationsById)
      ),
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
  const signal = options?.signal
  signal?.throwIfAborted()
  const { record, rows, events, recent } = await store.ownerShowRows(query, signal)
  signal?.throwIfAborted()
  if (!rows) {
    return { record, item: null, events: events.map(eventViewOf), recent: [] }
  }
  const recentViews = recent.map(eventViewOf)
  let workersTimedOut = false
  const [[view], commentMail] = await Promise.all([
    botItemViewsFromRows(deps, [record], rows, false, false, {
      ownerDetail: true,
      ...(signal ? { signal } : {}),
      onDeadlineExpired: () => {
        workersTimedOut = true
      }
    }),
    readBotItemCommentMail(
      recentViews,
      options?.orchestrationDb,
      options?.commentMailDeadlineMs,
      options?.orchestrationReader,
      signal
    )
  ])
  signal?.throwIfAborted()
  return {
    record,
    item: view!,
    events: events.map(eventViewOf),
    recent: recentViews,
    ...(commentMail ? { commentMail } : {}),
    ...(workersTimedOut ? { workersTimedOut: true as const } : {})
  }
}
