import { isQueuedAgentJournalSubmission } from '../../../shared/agent-session/requests/agent-session-queued-submission'
import type { RuntimeBotsPart } from '../../runtime/agent-session/runtime-bots-part'
import type { AgentSessionRecord } from '../../../shared/agent-session/lifecycle/agent-session-record'
import {
  isOrcaSessionId,
  type OrcaSessionId
} from '../../../shared/agent-session/identity/orca-session-address'
import { isBotGroupMemberSession } from '../../../shared/bots/groups/bot-group'
import {
  LOCAL_EXECUTION_HOST_ID,
  normalizeExecutionHostId
} from '../../../shared/execution-host/execution-host'
import { isFloatingWorkspaceId } from '../../../shared/workspace/identity/floating-workspace-worktree'
import {
  folderWorkspaceKey,
  parseWorkspaceKey
} from '../../../shared/workspace/identity/workspace-scope'
import { journalSqlReads } from '../../native-chat/agent-session-journal/journal-sql-reads'
import { readStructuredAgentSessionDetachedJobs } from '../../native-chat/agent-session-wire/termination/structured-agent-session-detached-jobs'
import { getStructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import {
  closeStructuredAgentSessionChild,
  isHeldInChatTab
} from '../../runtime/agent-session/lifecycle/structured-agent-session-close'
import type { RuntimeHostPart } from '../../runtime/construction/runtime-host-part'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { canonicalOrcaSessionId } from '../../runtime/orchestration/addressing/session-lineage/canonical-orca-session-id'
import {
  readAgentSessionRecordStore,
  resolveLineageRunningSession
} from '../../runtime/orchestration/addressing/session-lineage/structured-session-lineage'
import { isLocalBotHomeDirectory } from '../../workspaces/cleanup/chat-history/deleted-bot-home-paths'
import type { LookAroundRun } from '../automations/bot-background-run-history'
import {
  isBotBackgroundRun,
  type BotBackgroundRuns
} from '../automations/bot-background-run-records'
import type { BotLookState } from '../look-around/bot-look-around-state'

export type BotBackgroundRunLookup = BotBackgroundRuns & {
  get?: (botId: string) => BotLookState
  botOfHomeSummary?: (sessionId: string) => string | null
}

export type BotChatCloseGuards = {
  lastActivityAt: (
    record: Pick<AgentSessionRecord, 'createdAt' | 'lastTurn' | 'reopenedAt'>
  ) => number
  isThreadLinked: (ids: readonly string[]) => boolean
  owesNothing: (fromIds: readonly OrcaSessionId[], matchIds: ReadonlySet<string>) => boolean
}

/** Reads an unloaded chat through the reader pool: closing it needs no load. A loaded one's close reads its own. */
export async function hasQueuedRecoverableSubmission(
  host: NonNullable<ReturnType<typeof getStructuredAgentSessionHost>>,
  sessionId: OrcaSessionId
): Promise<boolean> {
  if (host.hasSession(sessionId)) {
    return false
  }
  try {
    const { submissions } = await journalSqlReads(
      host.deps.journalDatabase.readers,
      sessionId
    ).input({ kind: 'recoverable-submissions' })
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

/** True when a Look around, Tidy-up or Home summary session must stay open: running, continuable, or the latest finished run. */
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
  const isSummary = sessionIds.some((id) => (lookAround.botOfHomeSummary?.(id) ?? null) !== null)
  const isTidy =
    !isSummary &&
    (sessionIds.some((id) => lookAround.botOfReplyOnly(id) !== null) ||
      (record.conversationNameSource !== 'user' && record.conversationName === 'Tidy-up'))
  if (!isLook && !isTidy && !isSummary) {
    return true
  }
  return (
    (isLook && isProtectedInHistory(state.runs, sessionIds)) ||
    (isTidy && isProtectedInHistory(state.tidyUp?.runs, sessionIds)) ||
    (isSummary && isProtectedInHistory(state.homeSummary?.runs, sessionIds))
  )
}

type OrphanCandidateRecord = Pick<
  AgentSessionRecord,
  | 'sessionId'
  | 'location'
  | 'launchDirectory'
  | 'conversationName'
  | 'conversationNameSource'
  | 'lastTurn'
>

function readRuntimeStore(host: Pick<RuntimeHostPart, 'requireStore'>) {
  try {
    return host.requireStore()
  } catch {
    return undefined
  }
}

function isDeletedBotOrphanChat(
  runtime: {
    parts: {
      bots: Partial<Pick<RuntimeBotsPart, 'lookAround'>>
      host: Pick<RuntimeHostPart, 'requireStore'>
    }
  },
  liveBotWorkspaceIds: ReadonlySet<string>,
  record: OrphanCandidateRecord,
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
  const store = readRuntimeStore(runtime.parts.host)
  if (
    !store ||
    store.getFolderWorkspace(parsed.folderWorkspaceId) !== undefined ||
    store
      .getBotsIncludingPending()
      .some((bot) => bot.folderWorkspaceId === parsed.folderWorkspaceId)
  ) {
    return false
  }
  return (
    isLocalBotHomeDirectory(record.launchDirectory, botsRoot) ||
    Boolean(
      runtime.parts.bots.lookAround && isBotBackgroundRun(runtime.parts.bots.lookAround, record)
    )
  )
}

export function createDeletedBotOrphanSweeper(
  runtime: OrcaRuntimeService,
  bots: readonly { folderWorkspaceId: string }[],
  quietMs: number,
  guards: BotChatCloseGuards,
  botsRoot?: string | null
) {
  const liveBotWorkspaceIds = new Set(bots.map((bot) => folderWorkspaceKey(bot.folderWorkspaceId)))
  return {
    isCandidate: (record: OrphanCandidateRecord) =>
      isDeletedBotOrphanChat(runtime, liveBotWorkspaceIds, record, botsRoot),
    close: async (chatId: string): Promise<boolean> => {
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
      const rootId = canonicalOrcaSessionId(sessionId, store)
      if (
        isBotGroupMemberSession(sessionId) ||
        isBotGroupMemberSession(rootId) ||
        isHeldInChatTab(host.deps.store, sessionId, runtime.parts.chats)
      ) {
        return false
      }
      const fromIds = [...new Set([rootId, sessionId])]
      const matchIds = new Set<string>([...fromIds, chatId])
      const chatIds = [...matchIds]
      const eligible = (liveRecord: typeof record): boolean =>
        (host.deps.now?.() ?? Date.now()) - guards.lastActivityAt(liveRecord) >= quietMs &&
        isDeletedBotOrphanChat(
          runtime,
          new Set(
            runtime.parts.bots.records
              .list()
              .map((bot) => folderWorkspaceKey(bot.folderWorkspaceId))
          ),
          liveRecord,
          botsRoot
        ) &&
        host.reads.subscriberCount(sessionId) === 0 &&
        !guards.isThreadLinked(chatIds) &&
        guards.owesNothing(fromIds, matchIds)
      if (
        !eligible(record) ||
        (await hasQueuedRecoverableSubmission(host, sessionId)) ||
        (await readStructuredAgentSessionDetachedJobs(host.deps, sessionId)) !== 'none'
      ) {
        return false
      }
      return (
        await closeStructuredAgentSessionChild(sessionId, {
          evictedBy: 'bot-chat-orphaned',
          runtime,
          admitClose: (work) => {
            const live =
              work.state === 'idle' ? resolveLineageRunningSession(store, sessionId) : null
            return live?.kind === 'here' && live.sessionId === sessionId && eligible(live.record)
          }
        })
      ).stopped
    }
  }
}
