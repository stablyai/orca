import type { CodexHistoryDiskUsage } from '../../../../shared/workspace-cleanup/codex-history-disk-usage'
import type { CodexAccountHomeCandidate } from '../../../codex-accounts/managed-homes/host-codex-managed-home-ownership'

/** `timeMs` starts when the worker picks the request up, not while it waits behind another walk. */
export type CodexHistoryDiskUsageBudget = { maxEntries: number; timeMs: number }

export type CodexHistoryCwdTallyRequest = {
  /** Owned host homes eligible for deletion (excludes import-only source homes). */
  sweepHomes: string[]
  protectedRoots: string[]
  /** Rollouts with mtime at or after this epoch ms are within the idle grace period and skipped. */
  graceCutoffMs: number
  /** Optional lower caps for tests; production uses 50,000 cwds / 200,000 tracked entries. */
  caps?: { maxDistinctCwds?: number; maxTrackedEntries?: number }
}

export type CodexHistoryDiskUsageWorkerRequest = {
  id: number
  homes: string[]
  /** Account folders whose ownership the worker checks, since those reads block. */
  accounts: CodexAccountHomeCandidate[]
  systemCodexHomePath: string
  budget: CodexHistoryDiskUsageBudget
  /** When set, also tallies sweep-eligible bytes per rollout header cwd in the same walk. */
  cwdTally?: CodexHistoryCwdTallyRequest
}

export type CodexHistoryDiskUsageWorkerResponse =
  | {
      id: number
      ok: true
      usage: CodexHistoryDiskUsage
      bytesByCwd?: [string, number][]
    }
  | { id: number; ok: false; error: string }
