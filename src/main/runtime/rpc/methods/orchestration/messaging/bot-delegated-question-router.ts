// Entry router for `bots.items.set --status needs-you` on local bot-to-bot delegated items.
// Enforces Guard A duplicate-hop refusal, idempotent dedupe reuse, atomic post-store routing,
// and single enriched Needs you escalation for `--needs-human` or immediate chain exhaustion.
import type { BotItemAsk } from '#shared/bots/items/bot-item-ask'
import type { BotItemCommentImage } from '#shared/bots/items/bot-items'
import { BotItemError } from '../../../../../bots/items/bot-item-error'
import type { BotItemSetInput } from '../../../../../bots/items/bot-items-input'
import type { BotItemRecord } from '../../../../../bots/items/bot-items-schema'
import type {
  DelegatedQuestionEscalationReason,
  DelegatedQuestionHopNote
} from '../../../../../bots/requests/delegated-question-types'
import {
  delegatedQuestionDedupeKey,
  parseDelegatedQuestionHopNotes,
  parseDelegatedQuestionStringList
} from '../../../../orchestration/db/bot-requests/delegated-question-store'
import type { OrcaRuntimeService } from '../../../../orca-runtime'
import type { RpcContext } from '../../../core'
import type { BotItemWriter } from '../../bots/items/items-caller'
import { writeResult, type BotItemWriteResult } from '../../bots/items/write-support'
import {
  resolveInitialItemDelegation,
  resolveNextAvailableDelegationHop
} from './bot-delegated-question-chain'
import {
  admitDelegatedQuestionHopMail,
  claimDelegatedQuestionAttachments,
  delegatedBotNameOf,
  settleActiveDelegatedHopMessage
} from './bot-delegated-question-escalation'
import {
  buildDelegatedQuestionBlocker,
  buildDelegatedQuestionGoal,
  buildDelegatedQuestionWaitNote,
  buildDelegatedQuestionWaitingComment,
  buildEscalatedNeedsYouContent,
  type DelegatedQuestionEscalationSnapshot
} from './bot-delegated-question-format'
import { botRequestRecord } from './bot-request-record'
import { readCurrentTurnRequestIds } from './bot-turn-origin'

export type DirectNeedsYouSupport = {
  prepare: (content: { comment?: string; ask?: BotItemAsk }) => Promise<{
    setFields: Partial<
      Pick<
        BotItemSetInput,
        'askedInConversation' | 'askedFor' | 'chatQuestion' | 'suppressSlackOriginCard'
      >
    >
    finish: (written: BotItemWriteResult, wrote: boolean) => Promise<BotItemWriteResult>
  }>
}

/** Guard A: refuses an intermediate hop bot from opening a separate `Needs you` item during its turn
 *  handling a routed `delegated_question` so at most one `Needs you` card is ever surfaced. */
export async function assertNotDuplicateHopNeedsYou(
  runtime: OrcaRuntimeService,
  writer: Pick<BotItemWriter, 'sessionId' | 'actor' | 'bot'>,
  item: Pick<BotItemRecord, 'uid'>
): Promise<void> {
  const db = runtime.parts.orchestration.getOrchestrationDb()
  const requestIds = await readCurrentTurnRequestIds(
    runtime,
    db,
    writer.sessionId,
    writer.actor.chatId
  )
  for (const requestId of requestIds) {
    const dq = db.delegatedQuestions.getRoutingByCurrentMessageId(requestId)
    if (dq && dq.origin_item_uid !== item.uid && dq.current_bot_id === writer.bot.id) {
      const originName = delegatedBotNameOf(runtime, dq.origin_bot_id)
      throw new BotItemError(
        'invalid_argument',
        `This turn is handling a routed delegated question (${requestId}) from ${originName} on item ${dq.origin_item_number}. Do not open a separate Needs you item — reply directly with \`orca orchestration reply --id ${requestId} --body '<answer>'\`, pass it up with \`--forward\`, or escalate once with \`--escalate\`.`
      )
    }
  }
}

async function writeDirectEscalation(
  context: RpcContext,
  writer: BotItemWriter,
  item: BotItemRecord,
  draft: {
    originHandoffId: string | null
    dedupeKey: string
    goal: string
    blocker: string
    ask?: BotItemAsk
    images?: readonly BotItemCommentImage[]
    hopNotes: readonly DelegatedQuestionHopNote[]
    visitedBots: readonly string[]
    visitedHandoffs: readonly string[]
    hopCount: number
    escalationReason: DelegatedQuestionEscalationReason | null
  },
  input: {
    expectedVersion?: number
    title?: string
    description?: string
    doneMeans?: string
    images?: readonly BotItemCommentImage[]
    needsYouSupport?: DirectNeedsYouSupport
  }
): Promise<BotItemWriteResult> {
  const { runtime } = context
  const db = runtime.parts.orchestration.getOrchestrationDb()
  const store = runtime.parts.bots.botItems.store()
  const effectiveTitle = input.title ?? item.title
  const preview: DelegatedQuestionEscalationSnapshot = {
    origin_item_number: item.number,
    goal: draft.goal,
    blocker: draft.blocker,
    ask_json: draft.ask ? JSON.stringify(draft.ask) : null,
    visited_bots_json: JSON.stringify([...new Set(draft.visitedBots)]),
    hop_notes_json: JSON.stringify(draft.hopNotes),
    escalation_reason: draft.escalationReason
  }
  const enriched = buildEscalatedNeedsYouContent(
    preview,
    effectiveTitle,
    runtime.parts.bots.records.list()
  )
  const prepared = input.needsYouSupport ? await input.needsYouSupport.prepare(enriched) : null
  // Validate expectedVersion and write Needs you FIRST so failures never orphan orchestration rows.
  const outcome = await store.set(
    item.uid,
    {
      ...(input.expectedVersion !== undefined ? { expectedVersion: input.expectedVersion } : {}),
      ...(input.title !== undefined ? { title: input.title } : {}),
      ...(input.description !== undefined ? { description: input.description } : {}),
      ...(input.doneMeans !== undefined ? { doneMeans: input.doneMeans } : {}),
      status: 'needs_you',
      ...enriched,
      ...(input.images?.length ? { images: input.images } : {}),
      ...prepared?.setFields
    },
    writer.actor
  )
  const committed = db.delegatedQuestions.runAtomic('delegated_question_direct_escalate', () => {
    for (const stale of db.delegatedQuestions.cancelByOriginItem(item.uid)) {
      settleActiveDelegatedHopMessage(db, stale.current_message_id)
    }
    const created = db.delegatedQuestions.createOrReuse({
      originItemUid: item.uid,
      originItemNumber: item.number,
      originBotId: item.ownerBotId,
      originChatId: item.chatId,
      originHandoffId: draft.originHandoffId,
      dedupeKey: draft.dedupeKey,
      goal: draft.goal,
      blocker: draft.blocker,
      ask: draft.ask,
      images: draft.images,
      hopNotes: draft.hopNotes,
      status: 'escalated_needs_you',
      visitedBots: draft.visitedBots,
      visitedHandoffs: draft.visitedHandoffs,
      hopCount: draft.hopCount,
      escalationReason: draft.escalationReason
    })
    db.delegatedQuestions.attachNeedsYouEvent(created.row.id, item.uid, outcome.eventId)
    return created.row
  })
  const written = await writeResult(context, outcome, writer)
  const wrote = outcome.asked || Boolean(enriched.comment?.trim()) || enriched.ask !== undefined
  const finalized = prepared ? await prepared.finish(written, wrote) : written
  return { ...finalized, delegatedQuestion: { id: committed.id, status: 'escalated_needs_you' } }
}

/**
 * Intercepts `bots.items.set --status needs-you` for delegated items.
 * Returns `null` when the item is NOT bot-to-bot delegated (or already a bare owner-facing Needs you).
 */
export async function routeDelegatedItemQuestion(
  context: RpcContext,
  writer: BotItemWriter,
  item: BotItemRecord,
  input: {
    expectedVersion?: number
    title?: string
    description?: string
    doneMeans?: string
    comment?: string
    ask?: BotItemAsk
    images?: readonly BotItemCommentImage[]
    needsHuman?: boolean
    needsYouSupport?: DirectNeedsYouSupport
  }
): Promise<BotItemWriteResult | null> {
  const { runtime } = context
  const db = runtime.parts.orchestration.getOrchestrationDb()
  const store = runtime.parts.bots.botItems.store()
  const initial = await resolveInitialItemDelegation(db, store, item)
  if (!initial) {
    return null
  }

  const dedupeKey = delegatedQuestionDedupeKey(item.uid, input.comment, input.ask, input.images)
  const existing = db.delegatedQuestions.getOpenByOriginAndDedupeKey(item.uid, dedupeKey)
  if (existing) {
    const reused = await writeResult(
      context,
      { uid: item.uid, eventId: null, unchanged: true },
      writer
    )
    return {
      ...reused,
      delegatedQuestion: {
        id: existing.id,
        status: existing.status === 'routing' ? 'routing' : 'escalated_needs_you',
        ...(existing.current_bot_id
          ? { routedToBotName: delegatedBotNameOf(runtime, existing.current_bot_id) }
          : {}),
        reused: true
      }
    }
  }

  const effectiveTitle = input.title ?? item.title
  const effectiveDoneMeans =
    input.doneMeans !== undefined ? input.doneMeans || null : item.doneMeans
  const originHandoffRecord = initial.immediate.handoffRequestId
    ? botRequestRecord(db, initial.immediate.handoffRequestId)
    : null
  const goal = buildDelegatedQuestionGoal(
    { title: effectiveTitle, doneMeans: effectiveDoneMeans },
    originHandoffRecord?.request
  )
  const blocker = buildDelegatedQuestionBlocker(input.comment, input.ask)

  if (input.needsHuman === true) {
    return writeDirectEscalation(
      context,
      writer,
      item,
      {
        originHandoffId: initial.immediate.handoffRequestId,
        dedupeKey,
        goal,
        blocker,
        ask: input.ask,
        images: input.images,
        hopNotes: [],
        visitedBots: [item.ownerBotId],
        visitedHandoffs: [],
        hopCount: 0,
        escalationReason: 'needs_human'
      },
      input
    )
  }

  // If the item is already in `Needs you`, moving it to `waiting` is forbidden when a question stands
  // or when the owner set Needs you. Keep it on Needs you without falsely stamping `needs_human`.
  if (item.status === 'needs_you') {
    const priorEscalated = db.delegatedQuestions
      .listOpen({ originItemUid: item.uid, status: 'escalated_needs_you' })
      .at(-1)
    if (!priorEscalated) {
      return null
    }
    return writeDirectEscalation(
      context,
      writer,
      item,
      {
        originHandoffId: initial.immediate.handoffRequestId,
        dedupeKey,
        goal,
        blocker,
        ask: input.ask,
        images: input.images,
        hopNotes: parseDelegatedQuestionHopNotes(priorEscalated.hop_notes_json),
        visitedBots: parseDelegatedQuestionStringList(priorEscalated.visited_bots_json),
        visitedHandoffs: parseDelegatedQuestionStringList(priorEscalated.visited_handoffs_json),
        hopCount: priorEscalated.hop_count,
        escalationReason: priorEscalated.escalation_reason
      },
      input
    )
  }

  const hop = await resolveNextAvailableDelegationHop(runtime, db, store, {
    originItemUid: item.uid,
    currentBotId: null,
    currentChatId: null,
    currentHandoffId: null,
    visitedBots: [item.ownerBotId],
    visitedHandoffs: [],
    hopCount: 0,
    hopNotes: []
  })
  if (hop.kind === 'escalate') {
    return writeDirectEscalation(
      context,
      writer,
      item,
      {
        originHandoffId: initial.immediate.handoffRequestId,
        dedupeKey,
        goal,
        blocker,
        ask: input.ask,
        images: input.images,
        hopNotes: hop.hopNotes,
        visitedBots: hop.visitedBots,
        visitedHandoffs: hop.visitedHandoffs,
        hopCount: hop.hopCount,
        escalationReason: hop.reason
      },
      input
    )
  }

  await claimDelegatedQuestionAttachments(hop.targetSessionId, blocker, input.images ?? [])

  const waitNote = buildDelegatedQuestionWaitNote(hop.targetBot.name)
  const waitingComment = buildDelegatedQuestionWaitingComment(hop.targetBot.name, blocker)
  // Run store.set FIRST so expectedVersion/text checks reject cleanly before touching orchestration.db.
  const waitOutcome = await store.set(
    item.uid,
    {
      ...(input.expectedVersion !== undefined ? { expectedVersion: input.expectedVersion } : {}),
      ...(input.title !== undefined ? { title: input.title } : {}),
      ...(input.description !== undefined ? { description: input.description } : {}),
      ...(input.doneMeans !== undefined ? { doneMeans: input.doneMeans } : {}),
      status: 'waiting',
      note: waitNote,
      comment: waitingComment,
      ...(input.images?.length ? { images: input.images } : {})
    },
    writer.actor
  )

  let committed: ReturnType<typeof commitInitialDelegatedRoute>
  try {
    committed = commitInitialDelegatedRoute({
      runtime,
      db,
      item,
      writer,
      effectiveTitle,
      originHandoffId: initial.immediate.handoffRequestId,
      dedupeKey,
      goal,
      blocker,
      ask: input.ask,
      images: input.images,
      hop
    })
  } catch (error) {
    console.warn(
      '[bots] failed to commit delegated question route; reverting waiting status',
      error
    )
    if (item.status !== 'waiting') {
      const current = await store.get(item.uid).catch(() => null)
      if (current && current.status === 'waiting') {
        await store
          .set(item.uid, { expectedVersion: current.version, status: item.status }, writer.actor)
          .catch(() => undefined)
      }
    }
    throw error
  }

  if (committed.mail) {
    runtime.parts.mail.notifyMessageArrived(committed.mail.to_handle, 'question')
  }
  const written = await writeResult(context, waitOutcome, writer)
  return {
    ...written,
    delegatedQuestion: {
      id: committed.row.id,
      status: committed.row.status === 'routing' ? 'routing' : 'escalated_needs_you',
      routedToBotName:
        committed.kind === 'reused'
          ? delegatedBotNameOf(runtime, committed.row.current_bot_id)
          : hop.targetBot.name,
      ...(committed.kind === 'reused' ? { reused: true } : {})
    }
  }
}

function commitInitialDelegatedRoute(input: {
  runtime: OrcaRuntimeService
  db: ReturnType<OrcaRuntimeService['parts']['orchestration']['getOrchestrationDb']>
  item: BotItemRecord
  writer: BotItemWriter
  effectiveTitle: string
  originHandoffId: string | null
  dedupeKey: string
  goal: string
  blocker: string
  ask?: BotItemAsk
  images?: readonly BotItemCommentImage[]
  hop: Extract<Awaited<ReturnType<typeof resolveNextAvailableDelegationHop>>, { kind: 'route' }>
}) {
  const { runtime, db, item, writer, hop } = input
  return db.delegatedQuestions.runAtomic('delegated_question_route_initial', () => {
    const raced = db.delegatedQuestions.getOpenByOriginAndDedupeKey(item.uid, input.dedupeKey)
    if (raced) {
      return { kind: 'reused' as const, row: raced, mail: null }
    }
    for (const stale of db.delegatedQuestions.cancelByOriginItem(item.uid)) {
      settleActiveDelegatedHopMessage(db, stale.current_message_id)
    }
    const created = db.delegatedQuestions.createOrReuse({
      originItemUid: item.uid,
      originItemNumber: item.number,
      originBotId: item.ownerBotId,
      originChatId: item.chatId,
      originHandoffId: input.originHandoffId,
      dedupeKey: input.dedupeKey,
      goal: input.goal,
      blocker: input.blocker,
      ask: input.ask,
      images: input.images,
      hopNotes: hop.hopNotes,
      status: 'routing',
      currentBotId: hop.targetBot.id,
      currentChatId: hop.targetChatRoot,
      currentHandoffId: hop.handoffRequestId,
      visitedBots: hop.visitedBots,
      visitedHandoffs: hop.visitedHandoffs,
      hopCount: hop.hopCount
    })
    if (created.kind === 'reused') {
      return { kind: 'reused' as const, row: created.row, mail: null }
    }
    const mail = admitDelegatedQuestionHopMail({
      runtime,
      db,
      dq: created.row,
      originItemTitle: input.effectiveTitle,
      originSessionId: writer.sessionId,
      targetBot: hop.targetBot,
      targetSessionId: hop.targetSessionId,
      hopCount: hop.hopCount,
      hopNotes: hop.hopNotes,
      canForwardUp: hop.canForwardUp,
      upstreamBotName: hop.upstreamBotName,
      ask: input.ask,
      images: input.images
    })
    db.delegatedQuestions.setCurrentHop(created.row.id, {
      expectedMessageId: null,
      currentBotId: hop.targetBot.id,
      currentChatId: hop.targetChatRoot,
      currentHandoffId: hop.handoffRequestId,
      currentMessageId: mail.id,
      visitedBots: hop.visitedBots,
      visitedHandoffs: hop.visitedHandoffs,
      hopCount: hop.hopCount,
      hopNotes: hop.hopNotes
    })
    return { kind: 'created' as const, row: created.row, mail }
  })
}
