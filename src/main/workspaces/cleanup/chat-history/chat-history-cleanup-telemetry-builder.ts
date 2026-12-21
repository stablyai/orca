import { wslMappedDriveAnswers } from '../../../wsl/filesystem/wsl-mapped-drive-last-known'
import { wslMappedDriveLetterForCheck } from '../../../wsl/filesystem/wsl-mapped-drive-last-known-read'
import { areSafeCleanupPaths } from './folder-presence'
import type {
  AiVaultAgent,
  AiVaultSession
} from '../../../../shared/ai-vault/contracts/ai-vault-types'
import type { CodexRolloutDeleteKeptCounts } from '../../../codex/history/cleanup/codex-rollout-workspace-references'
import { resolveConsent } from '../../../telemetry/consent'
import { classifySession, type SweptSession } from './swept-transcript-eligibility'
import type { GlobalSettings } from '../../../../shared/settings/global-settings-types'
import type {
  ChatHistoryCleanupAgentTotals,
  ChatHistoryCleanupKeptReason,
  ChatHistoryCleanupTelemetry
} from '../../../telemetry/deleted-chats-telemetry'
import {
  goneFolderKey,
  goneFolderOf,
  type GoneFolder,
  type ListedFolders
} from './deleted-workspace-folders'
import type {
  ChatHistorySweepResult,
  GoneFolderGroupKeptCounts
} from './gone-workspace-folder-groups'

const KEPT_REASON_PRIORITY: readonly Exclude<ChatHistoryCleanupKeptReason, 'none'>[] = [
  'unsupported_agent',
  'no_writer_locks',
  'open_in_codex',
  'idle_grace',
  'uncopied',
  'active_or_open',
  'resumed_elsewhere',
  'fork_referenced',
  'attached_child',
  'spawned_child',
  'fork_index_incomplete',
  'empty_plain_with_compressed_sibling',
  'archive_restored_during_scan',
  'protected_root',
  'changed_mid_check',
  'unreadable',
  'invalid_stem',
  'codex_reconciliation_skipped',
  'still_allowed_false',
  'listed_claim',
  'not_in_parent',
  'still_exists'
]

export function emptyAgentTotals(): ChatHistoryCleanupAgentTotals {
  return { deleted: 0, bytes: 0, kept: 0, failed: 0 }
}

export function emptyCleanupTelemetry(
  outcome: ChatHistoryCleanupTelemetry['outcome']
): ChatHistoryCleanupTelemetry {
  return {
    outcome,
    nestedParents: 0,
    outOfScope: 0,
    agents: {
      orcaChats: emptyAgentTotals(),
      claude: emptyAgentTotals(),
      codex: emptyAgentTotals(),
      otherAgents: emptyAgentTotals()
    },
    topKeptReason: 'none'
  }
}

export function pickTopKeptReason(
  counts: Partial<Record<Exclude<ChatHistoryCleanupKeptReason, 'none'>, number>>
): ChatHistoryCleanupKeptReason {
  let top: ChatHistoryCleanupKeptReason = 'none'
  let topCount = 0
  for (const reason of KEPT_REASON_PRIORITY) {
    const count = counts[reason] ?? 0
    if (count > topCount) {
      top = reason
      topCount = count
    }
  }
  return top
}

export function addAgentTotals(
  target: ChatHistoryCleanupAgentTotals,
  source: ChatHistoryCleanupAgentTotals
): void {
  target.deleted += source.deleted
  target.bytes += source.bytes
  target.kept += source.kept
  target.failed += source.failed
}

export function agentTotalsFor(
  agents: { claude: ChatHistoryCleanupAgentTotals; codex: ChatHistoryCleanupAgentTotals },
  agent: AiVaultAgent
): ChatHistoryCleanupAgentTotals | null {
  return agent === 'claude' ? agents.claude : agent === 'codex' ? agents.codex : null
}

export function recordTranscriptRemovalTotals(
  agents: { claude: ChatHistoryCleanupAgentTotals; codex: ChatHistoryCleanupAgentTotals },
  targets: readonly { agent: AiVaultAgent }[],
  removed: {
    deleted: number
    failed: number
    freedBytes: number
    byAgent?: Partial<Record<'claude' | 'codex', ChatHistoryCleanupAgentTotals>>
  }
): void {
  if (removed.byAgent) {
    if (removed.byAgent.claude) {
      addAgentTotals(agents.claude, removed.byAgent.claude)
    }
    if (removed.byAgent.codex) {
      addAgentTotals(agents.codex, removed.byAgent.codex)
    }
    return
  }
  if (targets.length === 0) {
    return
  }
  const singleAgent = targets.every((t) => t.agent === 'codex')
    ? 'codex'
    : targets.every((t) => t.agent === 'claude')
      ? 'claude'
      : null
  const totals = singleAgent ? agentTotalsFor(agents, singleAgent) : null
  if (totals) {
    addAgentTotals(totals, {
      deleted: removed.deleted,
      bytes: removed.freedBytes,
      failed: removed.failed,
      kept: Math.max(0, targets.length - removed.deleted - removed.failed)
    })
  }
}

export function partitionSessionsForSweep(
  sessions: readonly SweptSession[],
  now: number,
  agents: { claude: ChatHistoryCleanupAgentTotals; codex: ChatHistoryCleanupAgentTotals },
  unverifiedDrives: ReadonlySet<string> = new Set()
): {
  candidates: { path: string; chat: Pick<AiVaultSession, 'agent' | 'filePath'> }[]
  otherAgentCwds: string[]
  idleGrace: number
  outOfScope: number
} {
  const candidates: { path: string; chat: Pick<AiVaultSession, 'agent' | 'filePath'> }[] = []
  const otherAgentCwds: string[] = []
  let idleGrace = 0
  let outOfScope = 0
  const wslMappedDrives = wslMappedDriveAnswers()
  for (const session of sessions) {
    if (!session.cwd) {
      continue
    }
    const paths = [session.cwd, session.filePath]
    if (
      !areSafeCleanupPaths(paths, wslMappedDrives) ||
      paths.some((path) => unverifiedDrives.has(wslMappedDriveLetterForCheck(path) ?? ''))
    ) {
      outOfScope += 1
      continue
    }
    const status = classifySession(session, now)
    if (status === 'outOfScope') {
      outOfScope += 1
      continue
    }
    if (status === 'unsupportedAgent') {
      otherAgentCwds.push(session.cwd)
      continue
    }
    if (status === 'idleGrace') {
      idleGrace += 1
      const totals = agentTotalsFor(agents, session.agent)
      if (totals) {
        totals.kept += 1
      }
      continue
    }
    candidates.push({
      path: session.cwd,
      chat: { agent: session.agent, filePath: session.filePath }
    })
  }
  return { candidates, otherAgentCwds, idleGrace, outOfScope }
}

export function buildSplitTranscriptResult(
  claudeCount: number,
  swept: ChatHistorySweepResult & { alreadyAbsent?: number },
  codexCount: number,
  rollouts: ChatHistorySweepResult
): ChatHistorySweepResult {
  return {
    deleted: swept.deleted + rollouts.deleted,
    failed: swept.failed + rollouts.failed,
    freedBytes: swept.freedBytes + rollouts.freedBytes,
    byAgent: {
      claude: {
        deleted: swept.deleted,
        bytes: swept.freedBytes,
        failed: swept.failed,
        kept: Math.max(0, claudeCount - swept.deleted - swept.failed - (swept.alreadyAbsent ?? 0))
      },
      codex: {
        deleted: rollouts.deleted,
        bytes: rollouts.freedBytes,
        failed: rollouts.failed,
        kept: Math.max(0, codexCount - rollouts.deleted - rollouts.failed)
      }
    },
    ...(rollouts.codexReconciliation ? { codexReconciliation: rollouts.codexReconciliation } : {})
  }
}

export function emptyGroupKeptCounts(): GoneFolderGroupKeptCounts {
  return { stillExists: 0, notInParent: 0, listedClaim: 0, stillAllowedFalse: 0 }
}

/** Counts local non-swept agent sessions in gone nested folders when telemetry is enabled. */
export async function countOtherAgentsInGoneFolders(
  cwds: readonly string[],
  parentIds: ReadonlySet<string>,
  listed: ListedFolders,
  settings: Pick<GlobalSettings, 'telemetry'>,
  resumed: boolean,
  signal?: AbortSignal
): Promise<number> {
  if (
    cwds.length === 0 ||
    resumed ||
    signal?.aborted ||
    resolveConsent(settings).effective !== 'enabled'
  ) {
    return 0
  }
  let count = 0
  const goneByPath = new Map<string, Promise<GoneFolder | null>>()
  for (const cwd of cwds) {
    if (signal?.aborted) {
      break
    }
    let pending = goneByPath.get(cwd)
    if (!pending) {
      pending = goneFolderOf(cwd)
      goneByPath.set(cwd, pending)
    }
    const folder = await pending
    if (folder && parentIds.has(folder.ancestorId) && !listed.claims.has(goneFolderKey(folder))) {
      count += 1
    }
  }
  return count
}

export function buildCleanupTelemetry(input: {
  outcome: ChatHistoryCleanupTelemetry['outcome']
  nestedParents: number
  outOfScope: number
  agents: ChatHistoryCleanupTelemetry['agents']
  groupKept: GoneFolderGroupKeptCounts
  nativeGroupKept: GoneFolderGroupKeptCounts
  kept: { idleGrace: number; resumedElsewhere: number; unreadable: number }
  nativeKept: { idleGrace: number; activeOrOpen: number; uncopied: number }
  codexKept?: CodexRolloutDeleteKeptCounts
}): ChatHistoryCleanupTelemetry {
  const { groupKept, nativeGroupKept, kept, nativeKept, codexKept } = input
  return {
    outcome: input.outcome,
    nestedParents: input.nestedParents,
    outOfScope: input.outOfScope,
    agents: input.agents,
    topKeptReason: pickTopKeptReason({
      unsupported_agent: input.agents.otherAgents.kept,
      no_writer_locks: codexKept?.noWriterLocks ?? 0,
      open_in_codex: codexKept?.openInCodex ?? 0,
      idle_grace: kept.idleGrace + nativeKept.idleGrace,
      uncopied: nativeKept.uncopied,
      active_or_open: nativeKept.activeOrOpen,
      resumed_elsewhere: kept.resumedElsewhere,
      fork_referenced: codexKept?.forkReferenced ?? 0,
      attached_child: codexKept?.attachedChild ?? 0,
      spawned_child: codexKept?.spawnedChild ?? 0,
      fork_index_incomplete: codexKept?.forkIndexIncomplete ?? 0,
      empty_plain_with_compressed_sibling: codexKept?.emptyPlainWithCompressedSibling ?? 0,
      archive_restored_during_scan: codexKept?.archiveRestoredDuringScan ?? 0,
      protected_root: codexKept?.protectedRoot ?? 0,
      changed_mid_check: codexKept?.changedMidCheck ?? 0,
      unreadable: kept.unreadable + (codexKept?.unreadable ?? 0),
      invalid_stem: codexKept?.invalidStem ?? 0,
      codex_reconciliation_skipped: codexKept?.codexReconciliationSkipped ?? 0,
      still_allowed_false:
        groupKept.stillAllowedFalse +
        nativeGroupKept.stillAllowedFalse +
        (codexKept?.stillAllowedFalse ?? 0),
      listed_claim: groupKept.listedClaim + nativeGroupKept.listedClaim,
      not_in_parent: groupKept.notInParent + nativeGroupKept.notInParent,
      still_exists: groupKept.stillExists + nativeGroupKept.stillExists
    })
  }
}
