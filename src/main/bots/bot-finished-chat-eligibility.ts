import { isQueuedAgentJournalSubmission } from '../../shared/agent-session/requests/agent-session-queued-submission'
import type { AgentSessionRecord } from '../../shared/agent-session/lifecycle/agent-session-record'
import {
  isOrcaSessionId,
  type OrcaSessionId
} from '../../shared/agent-session/identity/orca-session-address'
import { isBotGroupMemberSession } from '../../shared/bots/bot-group'
import {
  LOCAL_EXECUTION_HOST_ID,
  normalizeExecutionHostId
} from '../../shared/execution-host/execution-host'
import { isFloatingWorkspaceId } from '../../shared/workspace/identity/floating-workspace-worktree'
import {
  folderWorkspaceKey,
  parseWorkspaceKey
} from '../../shared/workspace/identity/workspace-scope'
import { findLinkForSession } from '../external-conversations/external-conversation-links'
import { getStructuredAgentSessionHost } from '../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { closeStructuredAgentSessionChild } from '../runtime/agent-session/lifecycle/structured-agent-session-close'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import { canonicalOrcaSessionId } from '../runtime/orchestration/addressing/session-lineage/canonical-orca-session-id'
import {
  readAgentSessionRecordStore,
  resolveLineageRunningSession
} from '../runtime/orchestration/addressing/session-lineage/structured-session-lineage'
import { sessionTabPlaceCheck } from '../runtime/orchestration/mailbox/routing/structured-session-mail-address'
import { isLocalBotHomeDirectory } from '../workspaces/cleanup/chat-history/deleted-bot-home-paths'
import type { LookAroundRun } from './bot-background-run-history'
import { isBotBackgroundRun, type BotBackgroundRuns } from './bot-background-run-records'
import type { BotLookState } from './bot-look-around-state'
import { sideChatOwesNoRunsOrAutomations } from './bot-side-chat-handover'

export type BotBackgroundRunLookup = BotBackgroundRuns & {
  get?: (botId: string) => BotLookState
}

export const botChatLastActivityAt = (
  record: Pick<AgentSessionRecord, 'createdAt' | 'lastTurn' | 'reopenedAt'>
): number => Math.max(record.createdAt, record.lastTurn?.at ?? 0, record.reopenedAt ?? 0)

export function sideChatOwesNothingSync(
  runtime: OrcaRuntimeService,
  botId: string,
  fromIds: readonly OrcaSessionId[],
  matchIds: ReadonlySet<string>
): boolean {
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

export function isThreadLinkedChat(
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

export async function hasQueuedRecoverableSubmission(
  host: NonNullable<ReturnType<typeof getStructuredAgentSessionHost>>,
  sessionId: OrcaSessionId
): Promise<boolean> {
  if (host.hasSession(sessionId)) {
    return false
  }
  try {
    const reads = await host.journalReads(sessionId)
    const { submissions } = await reads.input({ kind: 'recoverable-submissions' })
    return submissions.some(isQueuedAgentJournalSubmission)
  } catch {
    return true
  }
}

function isProtectedInHistory(
  runs: readonly LookAroundRun[] | undefined,
  sessionIds: readonly string[]
): boolean {
  const latestFinished = runs?.findLast((run) => run.endedAt !== undefined)
  if (!runs || !latestFinished) {
    return true
  }
  // Keep any running run, the newest run (covers a continuable usage-limited look), and the latest finished run.
  const kept = new Set<string>([latestFinished.sessionId, runs.at(-1)!.sessionId])
  for (const run of runs) {
    if (run.endedAt === undefined) {
      kept.add(run.sessionId)
    }
  }
  return sessionIds.some((id) => kept.has(id))
}

/** True when a Look around or Tidy-up session must stay open: running, continuable, or the latest finished run. */
export function isProtectedBackgroundRun(
  lookAround: BotBackgroundRunLookup | undefined,
  botId: string,
  record: Pick<
    AgentSessionRecord,
    'sessionId' | 'conversationName' | 'conversationNameSource' | 'lastTurn'
  >,
  sessionIds: readonly string[]
): boolean {
  if (!lookAround || typeof lookAround.get !== 'function') {
    return true
  }
  const state = lookAround.get(botId)
  const isLook =
    sessionIds.some((id) => lookAround.botOfLook(id) !== null) ||
    (record.conversationNameSource !== 'user' && record.conversationName === 'Look around')
  const isTidy =
    sessionIds.some((id) => lookAround.botOfTidyUp(id) !== null) ||
    (record.conversationNameSource !== 'user' && record.conversationName === 'Tidy-up')
  if (!isLook && !isTidy) {
    return true
  }
  return (
    (isLook && isProtectedInHistory(state.runs, sessionIds)) ||
    (isTidy && isProtectedInHistory(state.tidyUp?.runs, sessionIds))
  )
}

/** True only when an open/background folder chat provably belonged to a deleted local bot. */
export function isDeletedBotOrphanChat(
  runtime: Partial<Pick<OrcaRuntimeService, 'requireStore' | 'lookAround'>>,
  liveBotWorkspaceIds: ReadonlySet<string>,
  record: Pick<
    AgentSessionRecord,
    | 'sessionId'
    | 'location'
    | 'launchDirectory'
    | 'conversationName'
    | 'conversationNameSource'
    | 'lastTurn'
  >,
  botsRoot?: string | null
): boolean {
  const { location } = record
  const parsed = parseWorkspaceKey(location.workspaceId)
  if (
    normalizeExecutionHostId(location.executionHostId) !== LOCAL_EXECUTION_HOST_ID ||
    location.wslDistro !== null ||
    location.workspaceKind !== 'folder' ||
    parsed?.type !== 'folder' ||
    isFloatingWorkspaceId(location.workspaceId) ||
    liveBotWorkspaceIds.has(location.workspaceId)
  ) {
    return false
  }
  let store: ReturnType<OrcaRuntimeService['requireStore']> | undefined
  try {
    store = runtime.requireStore?.()
  } catch {
    return false
  }
  if (
    !store?.getFolderWorkspaces ||
    store.getFolderWorkspaces().some((entry) => entry.id === parsed.folderWorkspaceId) ||
    (store.getBotsIncludingPending?.() ?? store.getBots?.() ?? []).some(
      (bot) => bot.folderWorkspaceId === parsed.folderWorkspaceId
    )
  ) {
    return false
  }
  return (
    isLocalBotHomeDirectory(record.launchDirectory, botsRoot) ||
    Boolean(runtime.lookAround && isBotBackgroundRun(runtime.lookAround, record))
  )
}

/** Closes a quiet, idle, off-screen open/background chat belonging to a deleted local bot. */
export async function closeDeletedBotOrphanChat(
  runtime: OrcaRuntimeService,
  chatId: string,
  quietMs: number,
  botsRoot?: string | null
): Promise<boolean> {
  const host = getStructuredAgentSessionHost()
  const store = readAgentSessionRecordStore()
  if (!host || host.deps.store.readOnly || !store || !isOrcaSessionId(chatId)) {
    return false
  }
  const resolved = resolveLineageRunningSession(store, chatId)
  if (resolved.kind !== 'here' || !isOrcaSessionId(resolved.sessionId)) {
    return false
  }
  const { record, sessionId } = resolved
  const rootId = canonicalOrcaSessionId(sessionId)
  if (
    isBotGroupMemberSession(sessionId) ||
    isBotGroupMemberSession(rootId) ||
    sessionTabPlaceCheck(store)(sessionId) === 'closed'
  ) {
    return false
  }
  const now = () => host.deps.now?.() ?? Date.now()
  const liveWorkspaceIds = () =>
    new Set(runtime.bots.list().map((bot) => folderWorkspaceKey(bot.folderWorkspaceId)))
  const fromIds = [...new Set([rootId, sessionId])]
  const matchIds = new Set<string>([...fromIds, chatId])
  const chatIds = [...matchIds]
  const eligible = (liveRecord: typeof record): boolean =>
    now() - botChatLastActivityAt(liveRecord) >= quietMs &&
    isDeletedBotOrphanChat(runtime, liveWorkspaceIds(), liveRecord, botsRoot) &&
    host.reads.subscriberCount(sessionId) === 0 &&
    !isThreadLinkedChat(runtime, chatIds) &&
    sideChatOwesNothingSync(runtime, '', fromIds, matchIds)
  if (!eligible(record) || (await hasQueuedRecoverableSubmission(host, sessionId))) {
    return false
  }
  const outcome = await closeStructuredAgentSessionChild(sessionId, {
    runtime,
    admitClose: (work) => {
      const live = work.state === 'idle' ? resolveLineageRunningSession(store, sessionId) : null
      return (
        live?.kind === 'here' &&
        live.sessionId === sessionId &&
        sessionTabPlaceCheck(store)(sessionId) !== 'closed' &&
        eligible(live.record)
      )
    }
  })
  return outcome.stopped
}
