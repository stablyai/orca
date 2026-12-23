import type { AgentSessionRecord } from '../../../../shared/agent-session/lifecycle/agent-session-record'
import { agentSessionLeaseIsReleased } from '../../../../shared/agent-session/lifecycle/leases/agent-session-lease-adjudication'
import { isBotGroupMemberSession } from '../../../../shared/bots/groups/bot-group'
import { botHomes } from '../../../../shared/bots/chats/bot-home-of'
import {
  LOCAL_EXECUTION_HOST_ID,
  normalizeExecutionHostId
} from '../../../../shared/execution-host/execution-host'
import { deleteIdleOrcaChatsAfterMs } from '../../../../shared/settings/workspace-chat-history-settings'
import { getStructuredAgentSessionHost } from '../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { agentSessionRecordLastUsedAt } from '../../../runtime/agent-session/records/agent-session-record-forget'
import type { RuntimeStore } from '../../../runtime/construction/runtime-store-contract'
import {
  forgetHostNativeChats,
  listHostNativeChats,
  type ForgetHostNativeChatsOptions
} from './deleted-workspace-native-chats'
import type { ChatHistorySweepResult } from './gone-workspace-folder-groups'

export type IdleNativeChatClassification =
  | 'candidate'
  | 'outOfScope'
  | 'protected'
  | 'activeOrOpen'
  | 'retentionWindow'

export function idleNativeChatLastActivityAt(record: AgentSessionRecord): number {
  return Math.max(agentSessionRecordLastUsedAt(record), record.reopenedAt ?? 0)
}

/** Home sessions of every live or pending bot (owner and teammate shares). */
export function collectProtectedBotHomeSessionIds(
  store: Pick<RuntimeStore, 'getBots' | 'getBotsIncludingPending'>
): Set<string> {
  const ids = new Set<string>()
  const bots = store.getBotsIncludingPending?.() ?? store.getBots?.() ?? []
  for (const bot of bots) {
    for (const home of botHomes(bot)) {
      ids.add(home.sessionId)
    }
  }
  return ids
}

/** Classifies a local native chat for opt-in age-based retention in live workspaces. */
export function classifyIdleNativeChat(
  record: AgentSessionRecord,
  input: {
    now: number
    retentionMs: number
    isExplicitlyClosed: (sessionId: string) => boolean
    isTeammateHeld: (sessionId: string, workspaceId: string) => boolean
    protectedSessionIds: ReadonlySet<string>
  }
): IdleNativeChatClassification {
  if (normalizeExecutionHostId(record.location.executionHostId) !== LOCAL_EXECUTION_HOST_ID) {
    return 'outOfScope'
  }
  if (
    isBotGroupMemberSession(record.sessionId) ||
    input.protectedSessionIds.has(record.sessionId)
  ) {
    return 'protected'
  }
  if (
    !input.isExplicitlyClosed(record.sessionId) ||
    input.isTeammateHeld(record.sessionId, record.location.workspaceId) ||
    !agentSessionLeaseIsReleased(record.lease) ||
    record.lastTurn?.state === 'open'
  ) {
    return 'activeOrOpen'
  }
  if (input.now - idleNativeChatLastActivityAt(record) < input.retentionMs) {
    return 'retentionWindow'
  }
  return 'candidate'
}

export type IdleNativeChatCursor = {
  createdAt: number
  sessionId: string
}

export type IdleNativeChatSweepResult = ChatHistorySweepResult & {
  idleResumeAfter?: IdleNativeChatCursor
}

function isAtOrBeforeIdleCursor(
  record: Pick<AgentSessionRecord, 'createdAt' | 'sessionId'>,
  cursor: IdleNativeChatCursor
): boolean {
  return (
    record.createdAt > cursor.createdAt ||
    (record.createdAt === cursor.createdAt && record.sessionId.localeCompare(cursor.sessionId) >= 0)
  )
}

export type IdleNativeChatSweepDeps = {
  store: RuntimeStore
  now?: () => number
  signal?: AbortSignal
  budgetEndsAt?: number
  resumeAfter?: IdleNativeChatCursor
  listNativeChats?: () => readonly AgentSessionRecord[]
  getRecord?: (sessionId: string) => AgentSessionRecord | null
  isExplicitlyClosed?: (sessionId: string) => boolean
  isTeammateHeld?: (sessionId: string, workspaceId: string) => boolean
  forgetNativeChats?: (
    chats: readonly AgentSessionRecord[],
    shouldForget: (chat: AgentSessionRecord) => Promise<boolean>,
    options?: ForgetHostNativeChatsOptions
  ) => Promise<ChatHistorySweepResult>
}

const emptyResult = (): IdleNativeChatSweepResult => ({ deleted: 0, failed: 0, freedBytes: 0 })

/** Forgets explicitly closed, idle native chats in live workspaces when retention is enabled. */
export async function sweepIdleClosedNativeChats(
  deps: IdleNativeChatSweepDeps
): Promise<IdleNativeChatSweepResult> {
  const initialRetentionMs = deleteIdleOrcaChatsAfterMs(deps.store.getSettings())
  if (initialRetentionMs === null) {
    return emptyResult()
  }
  const now = deps.now ?? Date.now
  const isExplicitlyClosed =
    deps.isExplicitlyClosed ??
    ((sessionId: string) =>
      getStructuredAgentSessionHost()?.deps.store.isSessionExplicitlyClosed(sessionId) === true)
  const isTeammateHeld =
    deps.isTeammateHeld ??
    ((sessionId: string, workspaceId: string) =>
      getStructuredAgentSessionHost()?.deps.teammateListsChat?.(sessionId, workspaceId) === true)
  const readRecord =
    deps.getRecord ??
    ((sessionId: string) => getStructuredAgentSessionHost()?.deps.store.getRecord?.(sessionId))
  const protectedSessionIds = collectProtectedBotHomeSessionIds(deps.store)
  const records = (deps.listNativeChats ?? listHostNativeChats)()
  const currentNow = now()
  const candidates = records.filter(
    (record) =>
      (!deps.resumeAfter || !isAtOrBeforeIdleCursor(record, deps.resumeAfter)) &&
      classifyIdleNativeChat(record, {
        now: currentNow,
        retentionMs: initialRetentionMs,
        isExplicitlyClosed,
        isTeammateHeld,
        protectedSessionIds
      }) === 'candidate'
  )
  if (candidates.length === 0) {
    return emptyResult()
  }
  const forget = deps.forgetNativeChats ?? forgetHostNativeChats
  const result = await forget(
    candidates,
    async (chat) => {
      if (deps.signal?.aborted) {
        return false
      }
      const retentionMs = deleteIdleOrcaChatsAfterMs(deps.store.getSettings())
      if (retentionMs === null) {
        return false
      }
      const latest = readRecord(chat.sessionId)
      if (latest === null) {
        return false
      }
      return (
        classifyIdleNativeChat(latest ?? chat, {
          now: now(),
          retentionMs,
          isExplicitlyClosed,
          isTeammateHeld,
          protectedSessionIds: collectProtectedBotHomeSessionIds(deps.store)
        }) === 'candidate'
      )
    },
    {
      idleBefore: () => {
        const retentionMs = deleteIdleOrcaChatsAfterMs(deps.store.getSettings())
        return retentionMs === null ? Number.NEGATIVE_INFINITY : now() - retentionMs
      },
      requireExplicitlyClosed: true,
      budgetEndsAt: deps.budgetEndsAt,
      signal: deps.signal
    }
  )
  if (!result.resumeAfter) {
    return result
  }
  const stoppedAt = candidates.find((record) => record.sessionId === result.resumeAfter)
  return {
    ...result,
    ...(stoppedAt
      ? { idleResumeAfter: { createdAt: stoppedAt.createdAt, sessionId: stoppedAt.sessionId } }
      : {})
  }
}
