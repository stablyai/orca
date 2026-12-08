import type { RuntimeStore } from '../../../runtime/construction/runtime-store-contract'
import { deleteHostAiVaultSessionsPermanently } from '../../../ai-vault/deletion/host-session-delete'
import type {
  DeleteSessionsIfUnchangedRequest,
  DeleteSessionsIfUnchangedResult
} from '../../../ai-vault/deletion/session-delete-if-unchanged'
import {
  countOtherAgentsInGoneFolders,
  deleteHostOtherAgentSessions,
  deleteOtherAgentsInGoneFolder,
  isLegacyTargetEligible,
  isOtherDeletableAgent,
  listSessionsInScope,
  type OtherAgentTarget,
  type SweptSession
} from './deleted-workspace-other-agents'
import type { AgentSessionRecord } from '../../../../shared/agent-session/lifecycle/agent-session-record'
import { readListedFolders, readWorkspaceParents } from './deleted-workspace-folders'
import {
  sweepGoneWorkspaceFolderGroups,
  type ChatHistorySweepResult
} from './gone-workspace-folder-groups'
import {
  forgetHostNativeChats,
  listHostNativeChats,
  sweepNativeChatsWithTelemetry
} from './deleted-workspace-native-chats'
import type { ChatHistoryCleanupTelemetry } from '../../../telemetry/deleted-chats-telemetry'
import {
  agentTotalsFor,
  buildCleanupTelemetry,
  buildSplitTranscriptResult,
  emptyAgentTotals,
  emptyCleanupTelemetry,
  emptyGroupKeptCounts,
  partitionSessionsForSweep,
  recordTranscriptRemovalTotals
} from './chat-history-cleanup-telemetry-builder'
import {
  createCodexRolloutDeleteKeptCounts,
  deleteCodexRolloutsPermanently,
  type CodexRolloutDeleteKeptCounts
} from '../../../codex/history/cleanup/codex-rollout-permanent-delete'
import { listHostCodexRolloutHomes } from '../../../codex/history/cleanup/codex-host-rollout-homes'
import { createCodexRolloutHistoryReferencesClient } from '../../../codex/history/cleanup/codex-rollout-history-references-client'
import {
  createCodexWriterLockSession,
  prepareCodexRolloutWriterLocks
} from '../../../codex/history/cleanup/codex-rollout-writer-lock'
import { createCodexRolloutStateReconciler } from '../../../codex/history/cleanup/codex-rollout-state-reconciliation'
import { createHostChatHistorySessionLister } from '../../../codex/history/cleanup/codex-archived-rollout-discovery'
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
  const result: ChatHistorySweepResult = { deleted: 0, failed: 0, freedBytes: 0 }
  const foldersStarted = performance.now()
  const listed = await readListedFolders(deps.store, deps.signal, deps.botsRoot)
  if (!listed.complete) {
    console.info('[workspace-cleanup] Chat history sweep skipped: listed folders incomplete')
    const telemetry = emptyCleanupTelemetry('skipped_catalog_incomplete')
    return deps.resumeAfter
      ? { transcripts: result, orcaChats: result, resumeAfter: deps.resumeAfter, telemetry }
      : { transcripts: result, orcaChats: result, telemetry }
  }
  const parents = await readWorkspaceParents(deps.store, listed, deps.signal, deps.botsRoot)
  if (parents.ids.size === 0) {
    if (deps.isEnabled()) {
      console.info('[workspace-cleanup] Chat history sweep skipped: no workspace parent folders')
    }
    return {
      transcripts: result,
      orcaChats: result,
      telemetry: emptyCleanupTelemetry('skipped_no_nested_parents')
    }
  }
  const foldersMs = performance.now() - foldersStarted
  // Run Orca chats first so a long transcript pass cannot starve them.
  const nativePass = await sweepNativeChatsWithTelemetry({
    ...deps,
    listed,
    parentIds: parents.ids,
    botsRootPaths: parents.botsRootPaths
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
    maxDeletes: deps.maxDeletes ?? MAX_CHAT_HISTORY_DELETES_PER_SWEEP,
    kept: groupKept,
    onKept: (target: ChatHistoryTarget) => {
      agentTotalsFor(agents, target.agent).kept += 1
    }
  }
  const listStarted = performance.now()
  const sessions = deps.isEnabled()
    ? await listSessionsInScope(deps.listSessions, parents.scopePaths, deps.signal)
    : []
  const listMs = Math.round(foldersMs + (performance.now() - listStarted))
  const transcriptsStarted = performance.now()
  const partitioned = partitionSessionsForSweep(
    sessions,
    deps.now,
    agents,
    (deps.tombstones?.size ?? 0) > 0
  )
  kept.idleGrace += partitioned.idleGrace
  outOfScope += partitioned.outOfScope
  const transcripts = await sweepGoneWorkspaceFolderGroups(
    scope,
    partitioned.candidates,
    async (key, targets, stillGone) => {
      const legacyTargets = targets.filter((t) => t.agent === 'claude' || t.agent === 'codex')
      const otherTargets = targets.filter((t) => isOtherDeletableAgent(t.agent))
      const { byAgent, ...removed } =
        legacyTargets.length > 0
          ? await deps.deleteSessions(
              legacyTargets,
              (target) => isLegacyTargetEligible(target, key, stillGone, kept, groupKept),
              stillGone
            )
          : { deleted: 0, failed: 0, freedBytes: 0, byAgent: undefined }
      const other = await deleteOtherAgentsInGoneFolder({
        store: deps.store,
        folderKey: key,
        targets: otherTargets,
        removedAt: deps.tombstones?.get(key),
        stillGone,
        groupKept,
        kept,
        deleteOtherAgentSessions: deps.deleteOtherAgentSessions,
        signal: deps.signal
      })
      if (legacyTargets.length > 0) {
        recordTranscriptRemovalTotals(agents, legacyTargets, { ...removed, byAgent })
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
  const unsupportedAgentCount = await countOtherAgentsInGoneFolders(
    partitioned.otherAgentCwds,
    parents.ids,
    listed,
    deps.store.getSettings(),
    Boolean(transcripts.resumeAfter),
    deps.signal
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

/** The explicit backfill / sweep against this host's real session history. */
export function deleteChatHistoryOfDeletedWorkspaces(
  store: RuntimeStore,
  signal: AbortSignal,
  onlyOrcaChats?: ReadonlySet<string>,
  options?: ChatHistorySweepOptions
): Promise<ChatHistorySweepParts> {
  const references = createCodexRolloutHistoryReferencesClient(signal)
  const writerLocks = createCodexWriterLockSession()
  const reconciler = createCodexRolloutStateReconciler()
  const codexKept = createCodexRolloutDeleteKeptCounts()
  const listCodexHomes = () => listHostCodexRolloutHomes(store.getSettings())
  const now = Date.now()
  return sweepDeletedWorkspaceChatHistory({
    store,
    now,
    signal,
    ...options,
    codexKept,
    prepareTargets: (targets) =>
      prepareCodexRolloutWriterLocks(writerLocks, targets, listCodexHomes, signal),
    listSessions: createHostChatHistorySessionLister(listCodexHomes, now),
    deleteSessions: async (targets, shouldDelete, stillGone) => {
      const isCodex = (target: ChatHistoryTarget): boolean => target.agent === 'codex'
      const others = targets.filter((target) => !isCodex(target))
      const codex = targets.filter(isCodex)
      const empty: ChatHistorySweepResult = { deleted: 0, failed: 0, freedBytes: 0 }
      const swept =
        others.length > 0
          ? await deleteHostAiVaultSessionsPermanently(others, shouldDelete, signal)
          : empty
      const rollouts =
        codex.length > 0
          ? await deleteCodexRolloutsPermanently(
              codex,
              shouldDelete,
              listCodexHomes,
              references,
              stillGone,
              { referenceScope: 'backfill', writerLocks, reconciler, kept: codexKept, signal }
            )
          : empty
      return buildSplitTranscriptResult(others.length, swept, codex.length, rollouts)
    },
    deleteOtherAgentSessions: deleteHostOtherAgentSessions,
    listNativeChats: onlyOrcaChats
      ? () => listHostNativeChats().filter((chat) => onlyOrcaChats.has(chat.sessionId))
      : listHostNativeChats,
    forgetNativeChats: forgetHostNativeChats,
    isEnabled: () =>
      !onlyOrcaChats && store.getSettings().deleteAgentTranscriptsWithWorkspace === true,
    isOrcaChatsEnabled: () => store.getSettings().deleteOrcaChatsWithWorkspace === true
  }).finally(async () => {
    try {
      await references.save()
    } finally {
      await references.close()
    }
  })
}
