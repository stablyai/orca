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
import { getStructuredAgentSessionHost } from '../native-chat/agent-session-wire/host/structured-agent-session-registry'
import {
  closeStructuredAgentSessionChild,
  isHeldInChatTab
} from '../runtime/agent-session/lifecycle/structured-agent-session-close'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import type { RuntimeStore } from '../runtime/construction/runtime-store-contract'
import { canonicalOrcaSessionId } from '../runtime/orchestration/addressing/session-lineage/canonical-orca-session-id'
import {
  readAgentSessionRecordStore,
  resolveLineageRunningSession
} from '../runtime/orchestration/addressing/session-lineage/structured-session-lineage'
import {
  isLocalBotHomeDirectory,
  listedBotHomePaths,
  localFolderPathsEqual,
  lookupFolderWorkspace,
  resolveChatHistoryBotsRoot
} from '../workspaces/cleanup/chat-history/deleted-bot-home-paths'
import type { LookAroundRun } from './bot-background-run-history'
import { isBotBackgroundRun, type BotBackgroundRuns } from './bot-background-run-records'
import type { BotLookState } from './bot-look-around-state'

export type BotBackgroundRunLookup = BotBackgroundRuns & {
  get?: (botId: string) => BotLookState
}

export type BotChatCloseGuards = {
  lastActivityAt: (
    record: Pick<AgentSessionRecord, 'createdAt' | 'lastTurn' | 'reopenedAt'>
  ) => number
  isThreadLinked: (ids: readonly string[]) => boolean
  owesNothing: (fromIds: readonly OrcaSessionId[], matchIds: ReadonlySet<string>) => boolean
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

type OrphanCandidateRecord = Pick<
  AgentSessionRecord,
  | 'sessionId'
  | 'location'
  | 'launchDirectory'
  | 'conversationName'
  | 'conversationNameSource'
  | 'lastTurn'
>

function readRuntimeStore(runtime: Partial<Pick<OrcaRuntimeService, 'requireStore'>>) {
  try {
    return runtime.requireStore?.()
  } catch {
    return undefined
  }
}

/** A surviving folder workspace still counts as a deleted bot's home when it is an unclaimed
 *  local bot-home directory: the bot record is gone but its workspace row was not cleaned up. */
function isUnclaimedBotHomeWorkspace(
  store: RuntimeStore,
  workspace: { folderPath: string },
  botsRoot?: string | null
): boolean {
  const root = resolveChatHistoryBotsRoot(botsRoot)
  return (
    root !== null &&
    isLocalBotHomeDirectory(workspace.folderPath, root) &&
    !listedBotHomePaths(store, root).some((home) =>
      localFolderPathsEqual(home, workspace.folderPath)
    )
  )
}

function isDeletedBotOrphanChat(
  runtime: Partial<Pick<OrcaRuntimeService, 'requireStore' | 'lookAround'>>,
  liveBotWorkspaceIds: ReadonlySet<string>,
  record: OrphanCandidateRecord,
  botsRoot?: string | null,
  liveFolderIds?: ReadonlySet<string> | null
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
  const store = readRuntimeStore(runtime)
  if (!store || (!store.getFolderWorkspace && !store.getFolderWorkspaces)) {
    return false
  }
  if (
    (store.getBotsIncludingPending?.() ?? store.getBots?.() ?? []).some(
      (bot) => bot.folderWorkspaceId === parsed.folderWorkspaceId
    )
  ) {
    return false
  }
  const workspace = lookupFolderWorkspace(store, parsed.folderWorkspaceId)
  const workspaceGone = liveFolderIds
    ? !liveFolderIds.has(parsed.folderWorkspaceId)
    : workspace === undefined
  if (!workspaceGone && !(workspace && isUnclaimedBotHomeWorkspace(store, workspace, botsRoot))) {
    return false
  }
  return (
    isLocalBotHomeDirectory(record.launchDirectory, botsRoot) ||
    Boolean(runtime.lookAround && isBotBackgroundRun(runtime.lookAround, record))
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
  let liveFolderIds: ReadonlySet<string> | null | undefined
  const getLiveFolderIds = () => {
    if (liveFolderIds === undefined) {
      const store = readRuntimeStore(runtime)
      liveFolderIds =
        store && typeof store.getFolderWorkspace !== 'function' && store.getFolderWorkspaces
          ? new Set(store.getFolderWorkspaces().map((entry) => entry.id))
          : null
    }
    return liveFolderIds
  }
  return {
    isCandidate: (record: OrphanCandidateRecord) =>
      isDeletedBotOrphanChat(runtime, liveBotWorkspaceIds, record, botsRoot, getLiveFolderIds()),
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
        isHeldInChatTab(host.deps.store, sessionId, runtime)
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
          new Set(runtime.bots.list().map((bot) => folderWorkspaceKey(bot.folderWorkspaceId))),
          liveRecord,
          botsRoot
        ) &&
        host.reads.subscriberCount(sessionId) === 0 &&
        !guards.isThreadLinked(chatIds) &&
        guards.owesNothing(fromIds, matchIds)
      if (!eligible(record) || (await hasQueuedRecoverableSubmission(host, sessionId))) {
        return false
      }
      return (
        await closeStructuredAgentSessionChild(sessionId, {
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
