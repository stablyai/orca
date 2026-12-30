// Resolves host-attested bot-to-bot delegation chains across `bot item add --for`, `handoff`
// (including `--chat new`), and `bot item reassign`, checking cycles, hop limits, and availability.
import type { Bot } from '#shared/bot-types'
import {
  isOrcaSessionId,
  parseOrcaSessionAddress
} from '#shared/agent-session/identity/orca-session-address'
import { botMailSession } from '../../../../../bots/chats/bot-mail-chat'
import type { BotItemDelegation } from '../../../../../bots/items/bot-item-delegation'
import type { BotItemsRemote } from '../../../../../bots/items/bot-items-ops'
import type { BotItemRecord } from '../../../../../bots/items/bot-items-schema'
import {
  MAX_DELEGATION_HOPS,
  type DelegatedQuestionEscalationReason,
  type DelegatedQuestionHopNote
} from '../../../../../bots/requests/delegated-question-types'
import type { OrchestrationDb } from '../../../../orchestration/db/orchestration-db'
import { currentRunCoordinatorOrcaSessionId } from '../../../../orchestration/db/runs/run-coordinator-orca-session'
import type { OrcaRuntimeService } from '../../../../orca-runtime'
import { botChatTakingMail } from '../../bots/chats/chat-reach'
import { botRequestRecord } from './bot-request-record'

export type RawDelegationEdge = {
  fromBotId: string
  fromChatId: string
  handoffRequestId: string | null
  /** Optional index inside `originItem`'s own delegation stack when stepping through reassigns. */
  itemChainIndex?: number
}

export type ResolvedDelegationHop =
  | {
      kind: 'route'
      targetBot: Bot
      targetSessionId: string
      targetChatRoot: string
      handoffRequestId: string | null
      visitedBots: string[]
      visitedHandoffs: string[]
      hopCount: number
      hopNotes: DelegatedQuestionHopNote[]
      canForwardUp: boolean
      upstreamBotName?: string
    }
  | {
      kind: 'escalate'
      reason: DelegatedQuestionEscalationReason
      visitedBots: string[]
      visitedHandoffs: string[]
      hopCount: number
      hopNotes: DelegatedQuestionHopNote[]
    }

type ChainCursor = {
  botId: string | null
  chatId: string | null
  handoffRequestId: string | null
  itemChainIndex?: number
}

function chatRootOfHandle(
  runtime: OrcaRuntimeService,
  db: OrchestrationDb,
  handle: string | undefined,
  fallbackBotId: string
): string {
  let raw: string | null = null
  if (handle) {
    const parsed = parseOrcaSessionAddress(handle)
    if (parsed) {
      raw = parsed
    } else if (isOrcaSessionId(handle)) {
      raw = handle
    } else if (handle.startsWith('run:')) {
      const run = db.runs.getRun(handle.slice('run:'.length))
      raw = run ? currentRunCoordinatorOrcaSessionId(run) : null
    }
  }
  if (!raw) {
    raw =
      runtime.parts.bots.records.list().find((entry) => entry.id === fallbackBotId)
        ?.chatSessionId ?? null
  }
  return raw ? (runtime.parts.bots.botItems?.chatRootOf(raw) ?? raw) : ''
}

function localRequestEdge(
  runtime: OrcaRuntimeService,
  db: OrchestrationDb,
  requestId: string,
  childBotId: string
): RawDelegationEdge | 'excluded' | null {
  const req = db.botRequests.getBotRequest(requestId)
  const record = botRequestRecord(db, requestId)
  if (!req || !record) {
    return null
  }
  if (record.group !== undefined || record.fromPairedComputer !== undefined) {
    return 'excluded'
  }
  if (!record.fromBotId || record.fromBotId === childBotId) {
    return null
  }
  const msg = db.inbox.getMessageById(requestId)
  return {
    fromBotId: record.fromBotId,
    fromChatId: chatRootOfHandle(runtime, db, msg?.from_handle, record.fromBotId),
    handoffRequestId: requestId
  }
}

/** Resolves whether `item` has local bot-to-bot delegation; null for direct user / group / remote items. */
export async function resolveInitialItemDelegation(
  db: OrchestrationDb,
  store: Pick<BotItemsRemote, 'itemDelegationChain'>,
  item: BotItemRecord
): Promise<{ chain: BotItemDelegation[]; immediate: BotItemDelegation } | null> {
  const chain = await store.itemDelegationChain(item.uid)
  if (chain.length === 0) {
    return null
  }
  const immediate = chain.at(-1)!
  if (immediate.fromBotId === item.ownerBotId) {
    return null
  }
  if (immediate.handoffRequestId) {
    const record = botRequestRecord(db, immediate.handoffRequestId)
    if (record?.group !== undefined || record?.fromPairedComputer !== undefined) {
      return null
    }
  }
  return { chain, immediate }
}

/** Resolves the next host-attested upstream edge above `(currentBotId, currentHandoffId)`. */
function nextRawUpstreamEdge(
  runtime: OrcaRuntimeService,
  db: OrchestrationDb,
  itemChain: readonly BotItemDelegation[],
  current: ChainCursor
): RawDelegationEdge | null {
  // 1. Initial hop: pop the top of the originating item's own delegation stack.
  if (current.botId === null) {
    if (itemChain.length === 0) {
      return null
    }
    const index = itemChain.length - 1
    const edge = itemChain[index]!
    return { ...edge, itemChainIndex: index }
  }
  // 2. Remaining earlier edges recorded directly on the originating item (e.g. A -> B -> C via reassign).
  const currentIndex =
    current.itemChainIndex !== undefined
      ? current.itemChainIndex
      : itemChain.findLastIndex((entry) => entry.fromBotId === current.botId)
  if (currentIndex > 0) {
    const prev = itemChain[currentIndex - 1]!
    if (prev.handoffRequestId) {
      const record = botRequestRecord(db, prev.handoffRequestId)
      if (record?.group !== undefined || record?.fromPairedComputer !== undefined) {
        return null
      }
    }
    return { ...prev, itemChainIndex: currentIndex - 1 }
  }
  // 3. Follow `currentHandoffId`'s host-recorded `answersRequest` in `bot_requests`.
  //    Never walk recipient-owned `record.item` (belongs to `toBotId`) and never fall back blindly
  //    to chat-level `delegated_from_request_id` (which would leak later human turns in `--chat new`).
  if (current.handoffRequestId) {
    const currentRecord = botRequestRecord(db, current.handoffRequestId)
    if (currentRecord?.answersRequest) {
      const parent = localRequestEdge(runtime, db, currentRecord.answersRequest, current.botId)
      if (parent === 'excluded') {
        return null
      }
      if (parent) {
        return parent
      }
    }
  }
  return null
}

/** Resolves a live, reachable session id for `bot`, preferring `preferredChatId` and falling back
 *  to Home Chat. Returns `null` if no reachable session exists (never falls back to a closed chat). */
export async function resolveDelegatedTargetSession(
  runtime: OrcaRuntimeService,
  bot: Bot,
  preferredChatId: string | null
): Promise<{ sessionId: string; chatRoot: string } | null> {
  const rootOf = (id: string) => runtime.parts.bots.botItems?.chatRootOf(id) ?? id
  const preferredRoot = preferredChatId ? rootOf(preferredChatId) : null
  if (preferredRoot) {
    const direct = await botChatTakingMail(runtime, bot, preferredRoot).catch(() => null)
    if (direct) {
      return { sessionId: direct.sessionId, chatRoot: rootOf(direct.sessionId) }
    }
  }
  const homeRoot = bot.chatSessionId ? rootOf(bot.chatSessionId) : null
  if (homeRoot && homeRoot !== preferredRoot) {
    const homeDirect = await botChatTakingMail(runtime, bot, homeRoot).catch(() => null)
    if (homeDirect) {
      return { sessionId: homeDirect.sessionId, chatRoot: rootOf(homeDirect.sessionId) }
    }
  }
  const mailed = await botMailSession(
    runtime,
    bot,
    preferredChatId || bot.chatSessionId || ''
  ).catch(() => null)
  if (mailed) {
    const verified = await botChatTakingMail(runtime, bot, rootOf(mailed)).catch(() => null)
    if (verified) {
      return { sessionId: verified.sessionId, chatRoot: rootOf(verified.sessionId) }
    }
  }
  return null
}

/** Side-effect-free peek for an available unvisited upstream delegator (skipping paused/deleted
 *  intermediate hops and respecting `visitedHandoffs` + `MAX_DELEGATION_HOPS`). */
async function peekNextAvailableDelegator(
  runtime: OrcaRuntimeService,
  db: OrchestrationDb,
  itemChain: readonly BotItemDelegation[],
  bots: readonly Bot[],
  start: {
    cursor: ChainCursor
    visitedBots: readonly string[]
    visitedHandoffs: readonly string[]
    hopCount: number
  }
): Promise<Bot | undefined> {
  const seenBots = new Set(start.visitedBots)
  const seenHandoffs = new Set(start.visitedHandoffs)
  let hopCount = start.hopCount
  let cursor = start.cursor
  while (hopCount < MAX_DELEGATION_HOPS) {
    const next = nextRawUpstreamEdge(runtime, db, itemChain, cursor)
    if (!next) {
      return undefined
    }
    if (
      seenBots.has(next.fromBotId) ||
      (next.handoffRequestId !== null && seenHandoffs.has(next.handoffRequestId))
    ) {
      return undefined
    }
    seenBots.add(next.fromBotId)
    if (next.handoffRequestId) {
      seenHandoffs.add(next.handoffRequestId)
    }
    hopCount += 1
    const candidate = bots.find((entry) => entry.id === next.fromBotId)
    if (candidate && !candidate.paused) {
      const rootOf = (id: string) => runtime.parts.bots.botItems?.chatRootOf(id) ?? id
      const reachable =
        (next.fromChatId
          ? await botChatTakingMail(runtime, candidate, rootOf(next.fromChatId)).catch(() => null)
          : null) ??
        (candidate.chatSessionId
          ? await botChatTakingMail(runtime, candidate, rootOf(candidate.chatSessionId)).catch(
              () => null
            )
          : null)
      if (reachable) {
        return candidate
      }
    }
    cursor = {
      botId: next.fromBotId,
      chatId: next.fromChatId || null,
      handoffRequestId: next.handoffRequestId,
      itemChainIndex: next.itemChainIndex
    }
  }
  return undefined
}

/**
 * Walks upward from the current hop until an available unvisited local delegator is found,
 * recording hop notes for any unavailable (paused/deleted/unreachable) intermediate bots skipped.
 */
export async function resolveNextAvailableDelegationHop(
  runtime: OrcaRuntimeService,
  db: OrchestrationDb,
  store: Pick<BotItemsRemote, 'itemDelegationChain'>,
  input: {
    originItemUid: string
    currentBotId: string | null
    currentChatId: string | null
    currentHandoffId: string | null
    visitedBots: readonly string[]
    visitedHandoffs: readonly string[]
    hopCount: number
    hopNotes: readonly DelegatedQuestionHopNote[]
    /** Fallback escalation reason when no further upstream bot exists (e.g. 'unanswered'). */
    exhaustedReason?: DelegatedQuestionEscalationReason
  }
): Promise<ResolvedDelegationHop> {
  const itemChain = await store.itemDelegationChain(input.originItemUid)
  const bots = runtime.parts.bots.records.list()
  const visitedBots = [...input.visitedBots]
  const visitedHandoffs = [...input.visitedHandoffs]
  const hopNotes = [...input.hopNotes]
  let hopCount = input.hopCount
  let cursor: ChainCursor = {
    botId: input.currentBotId,
    chatId: input.currentChatId,
    handoffRequestId: input.currentHandoffId
  }
  let skippedUnavailable = false

  while (true) {
    const next = nextRawUpstreamEdge(runtime, db, itemChain, cursor)
    if (!next) {
      const reason =
        input.exhaustedReason ?? (skippedUnavailable ? 'delegator_unavailable' : 'chain_exhausted')
      return { kind: 'escalate', reason, visitedBots, visitedHandoffs, hopCount, hopNotes }
    }
    if (
      visitedBots.includes(next.fromBotId) ||
      (next.handoffRequestId !== null && visitedHandoffs.includes(next.handoffRequestId))
    ) {
      return {
        kind: 'escalate',
        reason: 'cycle_detected',
        visitedBots,
        visitedHandoffs,
        hopCount,
        hopNotes
      }
    }
    if (hopCount >= MAX_DELEGATION_HOPS) {
      return {
        kind: 'escalate',
        reason: 'hop_limit',
        visitedBots,
        visitedHandoffs,
        hopCount,
        hopNotes
      }
    }
    visitedBots.push(next.fromBotId)
    if (next.handoffRequestId) {
      visitedHandoffs.push(next.handoffRequestId)
    }
    hopCount += 1

    const candidateBot = bots.find((entry) => entry.id === next.fromBotId)
    if (!candidateBot || candidateBot.paused) {
      skippedUnavailable = true
      hopNotes.push({
        botId: next.fromBotId,
        botName: candidateBot?.name ?? next.fromBotId,
        action: 'unavailable',
        note: !candidateBot ? 'delegator bot was deleted' : 'delegator bot is paused'
      })
      cursor = {
        botId: next.fromBotId,
        chatId: next.fromChatId || null,
        handoffRequestId: next.handoffRequestId,
        itemChainIndex: next.itemChainIndex
      }
      continue
    }

    const session = await resolveDelegatedTargetSession(
      runtime,
      candidateBot,
      next.fromChatId || null
    )
    if (!session) {
      skippedUnavailable = true
      hopNotes.push({
        botId: candidateBot.id,
        botName: candidateBot.name,
        action: 'unavailable',
        note: 'delegator has no reachable chat'
      })
      cursor = {
        botId: candidateBot.id,
        chatId: next.fromChatId || null,
        handoffRequestId: next.handoffRequestId,
        itemChainIndex: next.itemChainIndex
      }
      continue
    }

    const upstreamBot = await peekNextAvailableDelegator(runtime, db, itemChain, bots, {
      cursor: {
        botId: candidateBot.id,
        chatId: next.fromChatId || session.chatRoot,
        handoffRequestId: next.handoffRequestId,
        itemChainIndex: next.itemChainIndex
      },
      visitedBots,
      visitedHandoffs,
      hopCount
    })
    return {
      kind: 'route',
      targetBot: candidateBot,
      targetSessionId: session.sessionId,
      targetChatRoot: next.fromChatId || session.chatRoot,
      handoffRequestId: next.handoffRequestId,
      visitedBots,
      visitedHandoffs,
      hopCount,
      hopNotes,
      canForwardUp: Boolean(upstreamBot),
      ...(upstreamBot ? { upstreamBotName: upstreamBot.name } : {})
    }
  }
}
