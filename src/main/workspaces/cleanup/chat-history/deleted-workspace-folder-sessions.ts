import { wslMappedDriveAnswers } from '../../../wsl/filesystem/wsl-mapped-drive-last-known'
import type { DeleteSessionIfUnchangedTarget } from '../../../ai-vault/deletion/session-delete-if-unchanged'
import { mergeCodexReconciliationSummaries } from '../../../codex/history/cleanup/codex-rollout-state-reconciliation'
import type { ChatHistoryCleanupAgentTotals } from '../../../telemetry/deleted-chats-telemetry'
import {
  agentTotalsFor,
  recordTranscriptRemovalTotals
} from './chat-history-cleanup-telemetry-builder'
import { readLastCodexRolloutCwd } from './codex-rollout-last-cwd'
import type { ChatHistorySweepDeps } from './deleted-workspace-chat-history'
import {
  collectMatchedFolderSessions,
  isCapturedTargetClaimed,
  readListedWorkspaceIdSet,
  workspaceSessionRevision
} from './deleted-workspace-folder-session-match'
import {
  deleteHostOtherAgentSessions,
  isOtherDeletableAgent,
  readLiveSleepingClaims
} from './deleted-workspace-other-agents'
import {
  isCwdInsideExistingFolder,
  readFolderWorkspaceCapturedSessions
} from './deleted-workspace-tombstones'
import type {
  ChatHistorySweepResult,
  GoneFolderGroupKeptCounts
} from './gone-workspace-folder-groups'
import { listedCatalogRevision } from './listed-catalog-revision'
import { checkChatStillIdleInFolder, checkStillIdleInFolder } from './transcript-last-cwd'

export async function sweepDeletedFolderWorkspaceSessions(
  deps: ChatHistorySweepDeps,
  scope: { kept: GoneFolderGroupKeptCounts; maxDeletes: number },
  transcripts: ChatHistorySweepResult,
  agents: Record<'orcaChats' | 'claude' | 'codex' | 'otherAgents', ChatHistoryCleanupAgentTotals>,
  kept: { idleGrace: number; resumedElsewhere: number; unreadable: number; changedMidCheck: number }
): Promise<void> {
  const budgetExpired = (): boolean =>
    deps.budgetEndsAt !== undefined && performance.now() >= deps.budgetEndsAt
  if (!deps.isEnabled() || deps.signal?.aborted || transcripts.resumeAfter || budgetExpired()) {
    return
  }
  const entries = readFolderWorkspaceCapturedSessions(deps.store, deps.now)
  if (entries.length === 0) {
    return
  }
  let cachedListed: { rev: number | null; ids: Set<string> } | null = null
  const isListed = (workspaceId: string): boolean => {
    const rev = listedCatalogRevision(deps.store)
    if (!cachedListed || rev === null || cachedListed.rev !== rev) {
      cachedListed = { rev, ids: readListedWorkspaceIdSet(deps.store) }
    }
    return cachedListed.ids.has(workspaceId)
  }
  let cachedClaims: { rev: string | null; claims: Set<string> } | null = null
  const readClaimsCached = (): Set<string> => {
    const catRev = listedCatalogRevision(deps.store)
    const sesRev = workspaceSessionRevision(deps.store)
    const rev = catRev !== null && sesRev !== null ? `${catRev}:${sesRev}` : null
    if (!cachedClaims || rev === null || cachedClaims.rev !== rev) {
      cachedClaims = { rev, claims: readLiveSleepingClaims(deps.store) }
    }
    return cachedClaims.claims
  }
  const wslMappedDrives = wslMappedDriveAnswers()
  const activeEntries = entries.filter((entry) => !isListed(entry.workspaceId))
  if (activeEntries.length === 0) {
    return
  }
  const { matchedByEntry, realFolders, resumeAfter } = await collectMatchedFolderSessions({
    activeEntries,
    listSessions: deps.listSessions,
    now: deps.now,
    signal: deps.signal,
    resumeAfter: deps.resumeAfter,
    budgetExpired
  })
  if (resumeAfter && !transcripts.resumeAfter) {
    transcripts.resumeAfter = resumeAfter
  }
  if (matchedByEntry.size === 0 || deps.signal?.aborted || budgetExpired()) {
    return
  }
  if (deps.prepareTargets) {
    await deps.prepareTargets([...matchedByEntry.values()].flatMap((g) => g.targets))
  }
  const deleteOther = deps.deleteOtherAgentSessions ?? deleteHostOtherAgentSessions
  for (const { entry, targets } of matchedByEntry.values()) {
    if (deps.signal?.aborted || transcripts.deleted >= scope.maxDeletes || budgetExpired()) {
      break
    }
    const realFolder = realFolders.get(entry.folderPath) ?? null
    const matchesCwd = (cwd: string): Promise<boolean> =>
      isCwdInsideExistingFolder(cwd, entry.folderPath, realFolder)
    const stillAllowed = async (): Promise<boolean> =>
      !deps.signal?.aborted && !budgetExpired() && deps.isEnabled() && !isListed(entry.workspaceId)
    const legacy = targets.filter((t) => t.agent === 'claude' || t.agent === 'codex')
    const others = targets.filter((t) => isOtherDeletableAgent(t.agent))
    if (legacy.length > 0) {
      if (!(await stillAllowed())) {
        scope.kept.stillAllowedFalse += legacy.length
        for (const t of legacy) {
          agentTotalsFor(agents, t.agent).kept += 1
        }
      } else {
        const removed = await deps.deleteSessions(
          legacy,
          async (target) => {
            if (!(await stillAllowed())) {
              scope.kept.stillAllowedFalse += 1
              return false
            }
            if (isCapturedTargetClaimed(readClaimsCached(), target)) {
              kept.resumedElsewhere += 1
              return false
            }
            const verdict =
              target.agent === 'codex'
                ? await checkStillIdleInFolder(
                    target.filePath,
                    matchesCwd,
                    deps.now,
                    entry.removedAt,
                    readLastCodexRolloutCwd
                  )
                : await checkChatStillIdleInFolder(
                    target.filePath,
                    matchesCwd,
                    deps.now,
                    entry.removedAt
                  )
            if (verdict !== 'eligible') {
              kept[verdict] += 1
              return false
            }
            if (isCapturedTargetClaimed(readClaimsCached(), target)) {
              kept.resumedElsewhere += 1
              return false
            }
            if (!(await stillAllowed())) {
              scope.kept.stillAllowedFalse += 1
              return false
            }
            return true
          },
          stillAllowed
        )
        recordTranscriptRemovalTotals(agents, legacy, removed)
        transcripts.deleted += removed.deleted
        transcripts.failed += removed.failed
        transcripts.freedBytes += removed.freedBytes
        if (removed.codexReconciliation) {
          transcripts.codexReconciliation = mergeCodexReconciliationSummaries(
            transcripts.codexReconciliation,
            removed.codexReconciliation
          )
        }
      }
    }
    // Check live claims immediately before each single-target off-main delete.
    for (const t of others) {
      if (deps.signal?.aborted || transcripts.deleted >= scope.maxDeletes || budgetExpired()) {
        break
      }
      if (!isOtherDeletableAgent(t.agent)) {
        continue
      }
      if (!(await stillAllowed())) {
        scope.kept.stillAllowedFalse += 1
        agents.otherAgents.kept += 1
        continue
      }
      if (isCapturedTargetClaimed(readClaimsCached(), t)) {
        kept.resumedElsewhere += 1
        agents.otherAgents.kept += 1
        continue
      }
      const reqTarget: DeleteSessionIfUnchangedTarget = {
        agent: t.agent,
        filePath: t.filePath,
        cwd: t.cwd ?? null,
        sessionId: t.sessionId ?? '',
        listedModifiedAt: t.modifiedAt ?? '',
        folderKey: entry.workspaceId,
        expectedFolderPath: entry.folderPath,
        removedAt: entry.removedAt
      }
      try {
        const r = await deleteOther(
          { targets: [reqTarget], now: deps.now, wslMappedDrives },
          deps.signal
        )
        recordTranscriptRemovalTotals(agents, [t], r)
        transcripts.deleted += r.deleted
        transcripts.failed += r.failed
        transcripts.freedBytes += r.freedBytes
        for (const k of [
          'idleGrace',
          'resumedElsewhere',
          'changedMidCheck',
          'unreadable'
        ] as const) {
          kept[k] += r.kept[k]
        }
      } catch (error) {
        if (deps.signal?.aborted || (error instanceof Error && error.name === 'AbortError')) {
          throw error
        }
        console.warn('[workspace-cleanup] Folder-workspace chat history delete failed:', error)
        transcripts.failed += 1
        agents.otherAgents.failed += 1
      }
    }
  }
}
