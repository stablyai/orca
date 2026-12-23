import type { RuntimeStore } from '../../../runtime/construction/runtime-store-contract'
import {
  AI_VAULT_SCOPE_PATHS_MAX_COUNT,
  type AiVaultSession
} from '../../../../shared/ai-vault/contracts/ai-vault-types'
import type { SweptSession } from './swept-transcript-eligibility'
import type { AgentSessionRecord } from '../../../../shared/agent-session/lifecycle/agent-session-record'
import { readListedFolders, readWorkspaceParents } from './deleted-workspace-folders'
import {
  sweepGoneWorkspaceFolderGroups,
  type ChatHistorySweepResult
} from './gone-workspace-folder-groups'
import { refreshCleanupMappedDrives } from './cleanup-mapped-drive-refresh'
import {
  sweepNativeChatsWithTelemetry,
  type OrcaChatDeletionObserver
} from './deleted-workspace-native-chats'
import type { ChatHistoryCleanupTelemetry } from '../../../telemetry/deleted-chats-telemetry'
import {
  agentTotalsFor,
  buildCleanupTelemetry,
  countOtherAgentsInGoneFolders,
  emptyAgentTotals,
  emptyCleanupTelemetry,
  emptyGroupKeptCounts,
  partitionSessionsForSweep,
  recordTranscriptRemovalTotals
} from './chat-history-cleanup-telemetry-builder'
import { isChatStillIdleInGoneFolder } from './transcript-last-cwd'
import { checkCodexRolloutStillIdleInGoneFolder } from './codex-rollout-last-cwd'
import type { CodexRolloutDeleteKeptCounts } from '../../../codex/history/cleanup/codex-rollout-permanent-delete'
import {
  buildChatHistorySweepSummary,
  logChatHistorySweepSummary,
  type ChatHistorySweepSummary
} from './chat-history-sweep-summary'
import type { IdleNativeChatCursor } from './idle-native-chats'

export type ChatHistorySweepParts = {
  transcripts: ChatHistorySweepResult
  orcaChats: ChatHistorySweepResult
  resumeAfter?: string
  idleResumeAfter?: IdleNativeChatCursor
  notScanned?: true
  telemetry?: ChatHistoryCleanupTelemetry
}
export type ChatHistorySweepOptions = Pick<ChatHistorySweepDeps, 'resumeAfter' | 'budgetEndsAt'> & {
  orcaChatDeletion?: OrcaChatDeletionObserver
  idleResumeAfter?: IdleNativeChatCursor
  /** Skips live-workspace idle retention (used by deleted-workspace-only backfill). */
  skipIdleRetention?: boolean
}
export type ChatHistoryTarget = Pick<AiVaultSession, 'agent' | 'filePath'>

type ChatHistorySweepDeps = {
  store: RuntimeStore
  now: number
  signal?: AbortSignal
  listSessions: (scopePaths: string[], signal?: AbortSignal) => Promise<SweptSession[]>
  deleteSessions: (
    targets: ChatHistoryTarget[],
    shouldDelete: (target: ChatHistoryTarget) => Promise<boolean>,
    stillGone: () => Promise<boolean>
  ) => Promise<ChatHistorySweepResult>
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
  nativeBudgetEndsAt?: number
  botsRoot?: string | null
}

async function listInScope(
  deps: ChatHistorySweepDeps,
  scopePaths: string[]
): Promise<SweptSession[]> {
  const sessions = new Map<string, SweptSession>()
  for (let start = 0; start < scopePaths.length; start += AI_VAULT_SCOPE_PATHS_MAX_COUNT) {
    deps.signal?.throwIfAborted()
    const batch = scopePaths.slice(start, start + AI_VAULT_SCOPE_PATHS_MAX_COUNT)
    for (const { agent, filePath, cwd, modifiedAt, executionHostId } of await deps.listSessions(
      batch,
      deps.signal
    )) {
      sessions.set(filePath, { agent, filePath, cwd, modifiedAt, executionHostId })
    }
  }
  return [...sessions.values()]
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
      ? {
          transcripts: result,
          orcaChats: result,
          resumeAfter: deps.resumeAfter,
          notScanned: true,
          telemetry
        }
      : { transcripts: result, orcaChats: result, notScanned: true, telemetry }
  }
  const parents = await readWorkspaceParents(deps.store, listed, deps.signal, deps.botsRoot)
  if (parents.ids.size === 0) {
    if (deps.isEnabled()) {
      console.info('[workspace-cleanup] Chat history sweep skipped: no workspace parent folders')
    }
    return {
      transcripts: result,
      orcaChats: result,
      notScanned: true,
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
  const kept = { idleGrace: 0, resumedElsewhere: 0, unreadable: 0 }
  const scope = {
    ...deps,
    listed,
    parentIds: parents.ids,
    kept: groupKept,
    onKept: (target: ChatHistoryTarget) => {
      const totals = agentTotalsFor(agents, target.agent)
      if (totals) {
        totals.kept += 1
      }
    }
  }
  const listStarted = performance.now()
  const sessions = deps.isEnabled() ? await listInScope(deps, parents.scopePaths) : []
  const listMs = Math.round(foldersMs + (performance.now() - listStarted))
  const transcriptsStarted = performance.now()
  const unverifiedDrives = await refreshCleanupMappedDrives(
    sessions.flatMap((session) => [session.cwd, session.filePath])
  )
  const partitioned = partitionSessionsForSweep(sessions, deps.now, agents, unverifiedDrives)
  kept.idleGrace += partitioned.idleGrace
  outOfScope += partitioned.outOfScope
  const transcripts = await sweepGoneWorkspaceFolderGroups(
    scope,
    partitioned.candidates,
    async (key, targets, stillGone) => {
      const { byAgent, ...removed } = await deps.deleteSessions(
        targets,
        async (target) => {
          if (target.agent === 'codex') {
            const verdict = await checkCodexRolloutStillIdleInGoneFolder(
              target.filePath,
              key,
              Date.now()
            )
            if (verdict !== 'eligible') {
              kept[verdict] += 1
              return false
            }
            if (!(await stillGone())) {
              groupKept.stillAllowedFalse += 1
              return false
            }
            return true
          }
          if (!(await isChatStillIdleInGoneFolder(target.filePath, key, Date.now()))) {
            kept.resumedElsewhere += 1
            return false
          }
          if (!(await stillGone())) {
            groupKept.stillAllowedFalse += 1
            return false
          }
          return true
        },
        stillGone
      )
      recordTranscriptRemovalTotals(agents, targets, { ...removed, byAgent })
      return removed
    },
    deps.prepareTargets ? (groups) => deps.prepareTargets?.(groups.flat()) : undefined
  )
  agents.otherAgents.kept += await countOtherAgentsInGoneFolders(
    partitioned.otherAgentCwds,
    parents.ids,
    listed,
    deps.store.getSettings(),
    Boolean(transcripts.resumeAfter),
    deps.signal
  )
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
    kept,
    nativeKept: nativePass.nativeKept,
    codexKept: deps.codexKept
  })
  return transcripts.resumeAfter
    ? { transcripts, orcaChats: nativePass.result, resumeAfter: transcripts.resumeAfter, telemetry }
    : { transcripts, orcaChats: nativePass.result, telemetry }
}
