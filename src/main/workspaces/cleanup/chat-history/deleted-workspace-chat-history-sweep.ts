import type { RuntimeStore } from '../../../runtime/construction/runtime-store-contract'
import type {
  DeleteSessionsIfUnchangedRequest,
  DeleteSessionsIfUnchangedResult
} from '../../../ai-vault/deletion/session-delete-if-unchanged'
import {
  countOtherAgentsInGoneFolders,
  deleteOtherAgentsInGoneFolder,
  isLegacyTargetEligible,
  isOtherDeletableAgent,
  listSessionsInScope,
  type OtherAgentTarget,
  type SweptSession
} from './deleted-workspace-other-agents'
import type { AgentSessionRecord } from '../../../../shared/agent-session/lifecycle/agent-session-record'
import { readListedFolders, readWorkspaceParents } from './deleted-workspace-folders'
import { sweepDeletedFolderWorkspaceSessions } from './deleted-workspace-folder-sessions'
import { mergeTombstoneKeys, readFolderWorkspaceTombstoneIds } from './deleted-workspace-tombstones'
import {
  sweepGoneWorkspaceFolderGroups,
  type ChatHistorySweepResult
} from './gone-workspace-folder-groups'
import { sweepNativeChatsWithTelemetry } from './deleted-workspace-native-chats'
import type { ChatHistoryCleanupTelemetry } from '../../../telemetry/deleted-chats-telemetry'
import {
  agentTotalsFor,
  buildCleanupTelemetry,
  emptyAgentTotals,
  emptyCleanupTelemetry,
  emptyGroupKeptCounts,
  partitionSessionsForSweep,
  recordTranscriptRemovalTotals
} from './chat-history-cleanup-telemetry-builder'
import type { CodexRolloutDeleteKeptCounts } from '../../../codex/history/cleanup/codex-rollout-permanent-delete'
import {
  buildChatHistorySweepSummary,
  logChatHistorySweepSummary,
  type ChatHistorySweepKeptCounts,
  type ChatHistorySweepSummary
} from './chat-history-sweep-summary'

export const MAX_CHAT_HISTORY_DELETES_PER_SWEEP = 1_000
export type { ChatHistorySweepKeptCounts, ChatHistorySweepResult, ChatHistorySweepSummary }
export type ChatHistorySweepParts = {
  transcripts: ChatHistorySweepResult
  orcaChats: ChatHistorySweepResult
  resumeAfter?: string
  telemetry?: ChatHistoryCleanupTelemetry
}
export type ChatHistorySweepOptions = Pick<
  ChatHistorySweepDeps,
  'resumeAfter' | 'budgetEndsAt' | 'maxDeletes' | 'tombstones'
>
export type ChatHistoryTarget = OtherAgentTarget

export type ChatHistorySweepDeps = {
  store: RuntimeStore
  now: number
  signal?: AbortSignal
  listSessions: (scopePaths: string[], signal?: AbortSignal) => Promise<SweptSession[]>
  deleteSessions: (
    targets: ChatHistoryTarget[],
    shouldDelete: (target: ChatHistoryTarget) => Promise<boolean>,
    stillGone: () => Promise<boolean>
  ) => Promise<ChatHistorySweepResult>
  deleteOtherAgentSessions?: (
    request: DeleteSessionsIfUnchangedRequest,
    signal?: AbortSignal
  ) => Promise<DeleteSessionsIfUnchangedResult>
  listNativeChats?: () => readonly AgentSessionRecord[]
  forgetNativeChats?: (
    chats: AgentSessionRecord[],
    shouldForget: (chat: AgentSessionRecord) => Promise<boolean>
  ) => Promise<ChatHistorySweepResult>
  isEnabled: () => boolean
  isOrcaChatsEnabled?: () => boolean
  codexKept?: CodexRolloutDeleteKeptCounts
  prepareTargets?: (targets: readonly ChatHistoryTarget[]) => Promise<void>
  onSummary?: (summary: ChatHistorySweepSummary) => void
  resumeAfter?: string
  budgetEndsAt?: number
  botsRoot?: string | null
  maxDeletes?: number
  tombstones?: ReadonlyMap<string, number>
}

/** Deletes Orca chats and transcripts whose Orca workspace folder is gone. */
export async function sweepDeletedWorkspaceChatHistory(
  deps: ChatHistorySweepDeps
): Promise<ChatHistorySweepParts> {
  const foldersStarted = performance.now()
  const listed = await readListedFolders(deps.store, deps.signal, deps.botsRoot)
  const empty: ChatHistorySweepResult = { deleted: 0, failed: 0, freedBytes: 0 }
  if (!listed.complete) {
    console.info('[workspace-cleanup] Chat history sweep skipped: listed folders incomplete')
    const telemetry = emptyCleanupTelemetry('skipped_catalog_incomplete')
    return deps.resumeAfter
      ? { transcripts: empty, orcaChats: empty, resumeAfter: deps.resumeAfter, telemetry }
      : { transcripts: empty, orcaChats: empty, telemetry }
  }
  const parents = await readWorkspaceParents(
    deps.store,
    listed,
    deps.signal,
    deps.botsRoot,
    deps.now
  )
  const tombstoneKeys = mergeTombstoneKeys(parents.tombstoneKeys, deps.tombstones)
  const folderTombstones = readFolderWorkspaceTombstoneIds(deps.store, deps.now)
  if (parents.ids.size === 0 && tombstoneKeys.size === 0 && folderTombstones.size === 0) {
    if (deps.isEnabled()) {
      console.info('[workspace-cleanup] Chat history sweep skipped: no workspace parent folders')
    }
    const telemetry = emptyCleanupTelemetry('skipped_no_nested_parents')
    return { transcripts: empty, orcaChats: empty, telemetry }
  }
  const foldersMs = performance.now() - foldersStarted
  // Run Orca chats first so a long transcript pass cannot starve them.
  const nativePass = await sweepNativeChatsWithTelemetry({
    ...deps,
    listed,
    parentIds: parents.ids,
    botsRootPaths: parents.botsRootPaths,
    tombstoneKeys,
    extraTombstoneKeys: deps.tombstones,
    folderTombstones
  })
  let outOfScope = nativePass.outOfScope
  const agents = {
    orcaChats: nativePass.totals,
    claude: emptyAgentTotals(),
    codex: emptyAgentTotals(),
    otherAgents: emptyAgentTotals()
  }
  const groupKept = emptyGroupKeptCounts()
  const kept = { idleGrace: 0, resumedElsewhere: 0, unreadable: 0, changedMidCheck: 0 }
  const scope = {
    ...deps,
    listed,
    parentIds: parents.ids,
    tombstoneKeys,
    extraTombstoneKeys: deps.tombstones,
    maxDeletes: deps.maxDeletes ?? MAX_CHAT_HISTORY_DELETES_PER_SWEEP,
    kept: groupKept,
    onKept: (target: ChatHistoryTarget) => {
      agentTotalsFor(agents, target.agent).kept += 1
    }
  }
  const listStarted = performance.now()
  const sessions =
    deps.isEnabled() && parents.scopePaths.length > 0
      ? await listSessionsInScope(deps.listSessions, parents.scopePaths, deps.signal)
      : []
  const listMs = Math.round(foldersMs + (performance.now() - listStarted))
  const transcriptsStarted = performance.now()
  const partitioned = partitionSessionsForSweep(sessions, deps.now, agents, tombstoneKeys.size > 0)
  kept.idleGrace += partitioned.idleGrace
  outOfScope += partitioned.outOfScope
  const transcripts = await sweepGoneWorkspaceFolderGroups(
    scope,
    partitioned.candidates,
    async (key, targets, stillGone) => {
      const removedAt = tombstoneKeys.get(key)
      const legacy = targets.filter((t) => t.agent === 'claude' || t.agent === 'codex')
      const otherTargets = targets.filter((t) => isOtherDeletableAgent(t.agent))
      const { byAgent, ...removed } =
        legacy.length > 0
          ? await deps.deleteSessions(
              legacy,
              (t) => isLegacyTargetEligible(t, key, stillGone, kept, groupKept, removedAt),
              stillGone
            )
          : { ...empty, byAgent: undefined }
      const other = await deleteOtherAgentsInGoneFolder({
        ...deps,
        folderKey: key,
        targets: otherTargets,
        removedAt,
        stillGone,
        groupKept,
        kept
      })
      if (legacy.length > 0) {
        recordTranscriptRemovalTotals(agents, legacy, { ...removed, byAgent })
      }
      if (otherTargets.length > 0) {
        recordTranscriptRemovalTotals(agents, otherTargets, other)
      }
      return {
        ...removed,
        deleted: removed.deleted + other.deleted,
        failed: removed.failed + other.failed,
        freedBytes: removed.freedBytes + other.freedBytes
      }
    },
    deps.prepareTargets ? (groups) => deps.prepareTargets?.(groups.flat()) : undefined
  )
  await sweepDeletedFolderWorkspaceSessions(deps, scope, transcripts, agents, kept)
  const unsupportedAgentCount = await countOtherAgentsInGoneFolders(
    partitioned.otherAgentCwds,
    parents.ids,
    listed,
    deps.store.getSettings(),
    Boolean(transcripts.resumeAfter),
    deps.signal,
    tombstoneKeys
  )
  agents.otherAgents.kept += unsupportedAgentCount
  const transcriptsMs = Math.round(performance.now() - transcriptsStarted)
  if (deps.isEnabled()) {
    const summary = buildChatHistorySweepSummary({
      listed: sessions.length,
      transcripts,
      groupKept,
      ...kept,
      codexKept: deps.codexKept,
      listMs,
      transcriptsMs
    })
    ;(deps.onSummary ?? logChatHistorySweepSummary)(summary)
  }
  const telemetry = buildCleanupTelemetry({
    outcome: transcripts.resumeAfter ? 'budget_resumed' : 'completed',
    nestedParents: parents.ids.size,
    outOfScope,
    agents,
    groupKept,
    nativeGroupKept: nativePass.groupKept,
    kept: { ...kept, unsupportedAgent: unsupportedAgentCount },
    nativeKept: nativePass.nativeKept,
    codexKept: deps.codexKept
  })
  return transcripts.resumeAfter
    ? { transcripts, orcaChats: nativePass.result, resumeAfter: transcripts.resumeAfter, telemetry }
    : { transcripts, orcaChats: nativePass.result, telemetry }
}
