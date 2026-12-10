import { wslMappedDriveAnswers } from '../../../wsl/filesystem/wsl-mapped-drive-last-known'
import { isSafeCleanupPath } from './folder-presence'
import type {
  AiVaultAgent,
  AiVaultSession
} from '../../../../shared/ai-vault/contracts/ai-vault-types'
import type { CodexRolloutDeleteKeptCounts } from '../../../codex/history/cleanup/codex-rollout-workspace-references'
import { classifySession } from './swept-transcript-eligibility'
import type { SweptSession } from './deleted-workspace-other-agents'
import type {
  ChatHistoryCleanupAgentTotals,
  ChatHistoryCleanupKeptReason,
  ChatHistoryCleanupTelemetry
} from '../../../telemetry/deleted-chats-telemetry'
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

type AgentBuckets = {
  claude: ChatHistoryCleanupAgentTotals
  codex: ChatHistoryCleanupAgentTotals
  otherAgents: ChatHistoryCleanupAgentTotals
}

export function agentTotalsFor(
  agents: AgentBuckets,
  agent: AiVaultAgent
): ChatHistoryCleanupAgentTotals {
  return agent === 'claude' ? agents.claude : agent === 'codex' ? agents.codex : agents.otherAgents
}

export function recordTranscriptRemovalTotals(
  agents: AgentBuckets,
  targets: readonly { agent: AiVaultAgent }[],
  removed: {
    deleted: number
    failed: number
    freedBytes: number
    byAgent?: Partial<Record<'claude' | 'codex' | 'otherAgents', ChatHistoryCleanupAgentTotals>>
  }
): void {
  if (removed.byAgent) {
    for (const key of ['claude', 'codex', 'otherAgents'] as const) {
      if (removed.byAgent[key]) {
        addAgentTotals(agents[key], removed.byAgent[key])
      }
    }
    return
  }
  if (targets.length === 0) {
    return
  }
  const bucket = targets.every((t) => t.agent === 'codex')
    ? agents.codex
    : targets.every((t) => t.agent === 'claude')
      ? agents.claude
      : targets.every((t) => t.agent !== 'claude' && t.agent !== 'codex')
        ? agents.otherAgents
        : null
  if (bucket) {
    addAgentTotals(bucket, {
      deleted: removed.deleted,
      bytes: removed.freedBytes,
      failed: removed.failed,
      kept: Math.max(0, targets.length - removed.deleted - removed.failed)
    })
  }
}

type SweptTarget = Pick<AiVaultSession, 'agent' | 'filePath' | 'cwd'> & {
  sessionId?: string
  modifiedAt?: string
}

export function partitionSessionsForSweep(
  sessions: readonly SweptSession[],
  now: number,
  agents: AgentBuckets,
  hasTombstones = false
): {
  candidates: { path: string; chat: SweptTarget }[]
  otherAgentCwds: string[]
  idleGrace: number
  outOfScope: number
} {
  const candidates: { path: string; chat: SweptTarget }[] = []
  const otherAgentCwds: string[] = []
  let idleGrace = 0
  let outOfScope = 0
  const wslMappedDrives = wslMappedDriveAnswers()
  for (const session of sessions) {
    if (!session.cwd) {
      continue
    }
    if (
      !isSafeCleanupPath(session.cwd, wslMappedDrives) ||
      !isSafeCleanupPath(session.filePath, wslMappedDrives)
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
    if (!hasTombstones && session.agent !== 'claude' && session.agent !== 'codex') {
      continue
    }
    if (status === 'idleGrace') {
      idleGrace += 1
      agentTotalsFor(agents, session.agent).kept += 1
      continue
    }
    candidates.push({
      path: session.cwd,
      chat: {
        agent: session.agent,
        filePath: session.filePath,
        cwd: session.cwd,
        ...(session.sessionId ? { sessionId: session.sessionId } : {}),
        modifiedAt: session.modifiedAt
      }
    })
  }
  return { candidates, otherAgentCwds, idleGrace, outOfScope }
}

export function buildSplitTranscriptResult(
  claudeCount: number,
  swept: ChatHistorySweepResult,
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
        kept: Math.max(0, claudeCount - swept.deleted - swept.failed)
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

export function buildCleanupTelemetry(input: {
  outcome: ChatHistoryCleanupTelemetry['outcome']
  nestedParents: number
  outOfScope: number
  agents: ChatHistoryCleanupTelemetry['agents']
  groupKept: GoneFolderGroupKeptCounts
  nativeGroupKept: GoneFolderGroupKeptCounts
  kept: {
    idleGrace: number
    resumedElsewhere: number
    unreadable: number
    changedMidCheck?: number
    unsupportedAgent?: number
  }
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
      unsupported_agent: kept.unsupportedAgent ?? input.agents.otherAgents.kept,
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
      changed_mid_check: (kept.changedMidCheck ?? 0) + (codexKept?.changedMidCheck ?? 0),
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
