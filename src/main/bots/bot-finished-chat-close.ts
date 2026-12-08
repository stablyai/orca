// Automatically closes a finished bot side chat when it is idle, off-screen, and owes nothing.
import { isQueuedAgentJournalSubmission } from '../../shared/agent-session/requests/agent-session-queued-submission'
import type { AgentSessionRecord } from '../../shared/agent-session/lifecycle/agent-session-record'
import {
  isOrcaSessionId,
  type OrcaSessionId
} from '../../shared/agent-session/identity/orca-session-address'
import { isBotGroupMemberSession } from '../../shared/bots/bot-group'
import { botHomeOfSession } from '../../shared/bots/bot-home-of'
import { botOfHomeWorkspace } from '../../shared/bots/bot-homes'
import { folderWorkspaceKey } from '../../shared/workspace/identity/workspace-scope'
import { findLinkForSession } from '../external-conversations/external-conversation-links'
import { getStructuredAgentSessionHost } from '../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { closeStructuredAgentSessionChild } from '../runtime/agent-session/lifecycle/structured-agent-session-close'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import { canonicalOrcaSessionId } from '../runtime/orchestration/addressing/session-lineage/canonical-orca-session-id'
import {
  clearedInto,
  readAgentSessionRecordStore,
  resolveLineageRunningSession
} from '../runtime/orchestration/addressing/session-lineage/structured-session-lineage'
import { sessionTabPlaceCheck } from '../runtime/orchestration/mailbox/routing/structured-session-mail-address'
import { isBotBackgroundRun } from './bot-background-run-records'
import { sideChatOwesNoRunsOrAutomations } from './bot-side-chat-handover'

export type FinishedBotChatCloseReason = 'task' | 'quiet'

export const QUIET_BOT_CHAT_CLOSE_MS = 7 * 24 * 60 * 60 * 1000
export const QUIET_BOT_CHAT_SWEEP_INTERVAL_MS = 24 * 60 * 60 * 1000

const START_PASS_LIMIT = 200

const botChatLastActivityAt = (
  record: Pick<AgentSessionRecord, 'createdAt' | 'lastTurn' | 'reopenedAt'>
): number => Math.max(record.createdAt, record.lastTurn?.at ?? 0, record.reopenedAt ?? 0)

const rootOf = (id: string) => (isOrcaSessionId(id) ? canonicalOrcaSessionId(id) : id)

const sideChatOwesNothingSync = (
  runtime: OrcaRuntimeService,
  botId: string,
  fromIds: readonly OrcaSessionId[],
  matchIds: ReadonlySet<string>
): boolean => {
  const db = runtime.getExistingOrchestrationDb
    ? runtime.getExistingOrchestrationDb()
    : runtime.getOrchestrationDb()
  return sideChatOwesNoRunsOrAutomations(
    db,
    runtime.listAutomations?.() ?? [],
    botId,
    fromIds,
    matchIds
  )
}

function isThreadLinkedChat(
  runtime: Partial<Pick<OrcaRuntimeService, 'getExternalConversationSeam' | 'requireStore'>>,
  ids: readonly string[]
): boolean {
  const seam = runtime.getExternalConversationSeam?.()
  if (seam && ids.some((id) => Boolean(seam.linkForSession(id)))) {
    return true
  }
  try {
    const store = runtime.requireStore?.()
    if (store && ids.some((id) => Boolean(findLinkForSession(store, id)))) {
      return true
    }
  } catch {
    // Store not ready; fall back to seam check above.
  }
  return false
}

/** Closes a finished bot side chat through the normal idle-gated close path when it owes nothing
 *  and nobody is viewing it. Returns true only when the chat was closed. */
export async function closeFinishedBotChat(
  runtime: OrcaRuntimeService,
  botId: string,
  chatId: string,
  why: FinishedBotChatCloseReason
): Promise<boolean> {
  const host = getStructuredAgentSessionHost()
  if (!host || host.deps.store.readOnly || !isOrcaSessionId(chatId)) {
    return false
  }
  const bot = runtime.bots.list().find((entry) => entry.id === botId)
  if (!bot) {
    return false
  }
  const store = readAgentSessionRecordStore()
  if (!store) {
    return false
  }
  const resolved = resolveLineageRunningSession(store, chatId)
  if (resolved.kind !== 'here') {
    return false
  }
  const record = resolved.record
  const sessionId = resolved.sessionId
  if (!isOrcaSessionId(sessionId)) {
    return false
  }
  const rootId = canonicalOrcaSessionId(sessionId)
  if (
    botHomeOfSession(bot, rootId, rootOf) !== null ||
    isBotGroupMemberSession(sessionId) ||
    isBotGroupMemberSession(rootId) ||
    !botOfHomeWorkspace([bot], record.location.workspaceId) ||
    isBotBackgroundRun(runtime.lookAround, record)
  ) {
    return false
  }
  const tabPlace = sessionTabPlaceCheck(store)
  if (tabPlace(sessionId) === 'closed') {
    return false
  }
  const now = () => host.deps.now?.() ?? Date.now()
  if (why === 'quiet' && now() - botChatLastActivityAt(record) < QUIET_BOT_CHAT_CLOSE_MS) {
    return false
  }
  const fromIds = [...new Set([rootId, sessionId])]
  const matchIds = new Set<string>([...fromIds, chatId])
  const chatIds = [...matchIds]
  if (
    isThreadLinkedChat(runtime, chatIds) ||
    host.reads.subscriberCount(sessionId) > 0 ||
    !sideChatOwesNothingSync(runtime, bot.id, fromIds, matchIds)
  ) {
    return false
  }
  const itemsRev = runtime.botItems?.itemWrites?.value
  if (why === 'task') {
    const itemsStore = await runtime.botItems?.existingStore?.().catch(() => null)
    if (!itemsStore) {
      return false
    }
    try {
      if (!(await itemsStore.hasItemsInChats(bot.id, chatIds))) {
        return false
      }
      const open = await itemsStore.openInChats(bot.id, chatIds, 1)
      if (open.total !== 0) {
        return false
      }
    } catch {
      return false
    }
  } else if (runtime.botItems?.existingStore) {
    try {
      const itemsStore = await runtime.botItems.existingStore()
      if (itemsStore) {
        const open = await itemsStore.openInChats(bot.id, chatIds, 1)
        if (open.total !== 0) {
          return false
        }
      }
    } catch {
      return false
    }
  }
  if (!host.hasSession(sessionId)) {
    try {
      const reads = await host.journalReads(sessionId)
      const { submissions } = await reads.input({ kind: 'recoverable-submissions' })
      if (submissions.some(isQueuedAgentJournalSubmission)) {
        return false
      }
    } catch {
      return false
    }
  }
  const recheck = (): boolean => {
    const live = resolveLineageRunningSession(store, sessionId)
    return (
      live.kind === 'here' &&
      live.sessionId === sessionId &&
      sessionTabPlaceCheck(store)(sessionId) !== 'closed' &&
      host.reads.subscriberCount(sessionId) === 0 &&
      (why !== 'quiet' || now() - botChatLastActivityAt(live.record) >= QUIET_BOT_CHAT_CLOSE_MS) &&
      runtime.botItems?.itemWrites?.value === itemsRev &&
      !isThreadLinkedChat(runtime, chatIds) &&
      sideChatOwesNothingSync(runtime, bot.id, fromIds, matchIds)
    )
  }
  const outcome = await closeStructuredAgentSessionChild(sessionId, {
    runtime,
    admitClose: (work) => work.state === 'idle' && recheck()
  })
  return outcome.stopped
}

export type QuietBotChatSweepCursor = { offset: number }

async function sweepOpenBotChats(
  runtime: OrcaRuntimeService,
  options: {
    now?: number
    cursor?: QuietBotChatSweepCursor
    limit?: number
    includeTask: boolean
    warnMessage: string
  }
): Promise<number> {
  const host = getStructuredAgentSessionHost()
  if (!host || host.deps.store.readOnly) {
    return 0
  }
  const bots = runtime.bots.list()
  if (bots.length === 0) {
    return 0
  }
  const store = host.deps.store
  const currentTime = options.now ?? host.deps.now?.() ?? Date.now()
  const limit = options.limit ?? START_PASS_LIMIT
  const botsByWorkspace = new Map<string, (typeof bots)[number]>(
    bots.map((bot) => [folderWorkspaceKey(bot.folderWorkspaceId), bot])
  )
  const openIds = [
    ...new Set([...store.listVisibleSessionIds(), ...store.listBackgroundSessionIds()])
  ]
  const start = openIds.length > 0 && options.cursor ? options.cursor.offset % openIds.length : 0
  let visited = 0
  let checked = 0
  let closed = 0
  for (; visited < openIds.length && checked < limit; visited += 1) {
    const sessionId = openIds[(start + visited) % openIds.length]
    if (!isOrcaSessionId(sessionId)) {
      continue
    }
    const record = store.getConversation(sessionId)
    if (!record || clearedInto(record) !== null) {
      continue
    }
    const bot = botsByWorkspace.get(record.location.workspaceId)
    if (!bot) {
      continue
    }
    const isQuiet = currentTime - botChatLastActivityAt(record) >= QUIET_BOT_CHAT_CLOSE_MS
    if (!options.includeTask && !isQuiet) {
      continue
    }
    checked += 1
    try {
      if (options.includeTask && (await closeFinishedBotChat(runtime, bot.id, sessionId, 'task'))) {
        closed += 1
      } else if (isQuiet && (await closeFinishedBotChat(runtime, bot.id, sessionId, 'quiet'))) {
        closed += 1
      }
    } catch (error: unknown) {
      host.deps.logger.warn(options.warnMessage, {
        scope: 'bot-finished-chat-close',
        sessionId,
        error
      })
    }
  }
  if (options.cursor) {
    options.cursor.offset = openIds.length > 0 ? (start + visited) % openIds.length : 0
  }
  return closed
}

/** One bounded pass at host start over tabbed + background chats in bot homes to clear backlog
 *  of finished task chats and quiet chats that owe nothing. */
export function closeFinishedBotChatsOnStart(runtime: OrcaRuntimeService): Promise<number> {
  return sweepOpenBotChats(runtime, {
    includeTask: true,
    warnMessage: 'closing finished bot chat at host start failed'
  })
}

/** One bounded pass over tabbed + background chats in bot homes older than 7 quiet days.
 *  Rotates via `cursor` so persistently blocked chats cannot starve later eligible ones. */
export function closeQuietBotChats(
  runtime: OrcaRuntimeService,
  now?: number,
  cursor?: QuietBotChatSweepCursor,
  limit = START_PASS_LIMIT
): Promise<number> {
  return sweepOpenBotChats(runtime, {
    now,
    cursor,
    limit,
    includeTask: false,
    warnMessage: 'closing quiet bot chat failed'
  })
}

/** Piggybacks a daily quiet-chat close pass onto the existing idle-sweep tick without new timers. */
export function createDailyQuietBotChatSweep(
  runtime: OrcaRuntimeService,
  intervalMs = QUIET_BOT_CHAT_SWEEP_INTERVAL_MS,
  initialLastRunAt: number | null = null,
  limit = START_PASS_LIMIT
): (now: number) => Promise<number> {
  let lastRunAt = initialLastRunAt
  const cursor: QuietBotChatSweepCursor = { offset: 0 }
  return async (now: number): Promise<number> => {
    if (lastRunAt !== null && now - lastRunAt < intervalMs) {
      return 0
    }
    lastRunAt = now
    return closeQuietBotChats(runtime, now, cursor, limit)
  }
}
