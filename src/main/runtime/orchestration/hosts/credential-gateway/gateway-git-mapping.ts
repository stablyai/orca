import type { OrchestrationDb } from '../../db/orchestration-db'
import type { OrcaRuntimeService } from '../../../orca-runtime'
import { activeHostWork, linkedCheckout, type HostWork } from '../../db/hosts/host-repo-store'
import {
  answeredWorktreeBranch,
  answeredWorktreeId
} from '../../federation/remote-owned/remote-owned-answers'
import { seedingHostRepos } from '../host-job-seed-state'

/**
 * The coordinator's own checkout the owner linked a host's repository to; null leaves that work
 * without git (fail closed). The credential gateway takes git scope only from this checkout, never from the host.
 */
export function gatewayGitCheckoutFor(
  db: OrchestrationDb,
  environmentId: string,
  hostRepo: string
): string | null {
  return linkedCheckout(db, environmentId, hostRepo)
}

/** The work placed on a host now (starting or running), with the repo each Task works in: what the
 *  gateway may let the host's own Orca fetch for (worktree creation, restore). */
export function hostGitWork(db: OrchestrationDb, environmentId: string): HostWork[] {
  return activeHostWork(db, environmentId)
}

// Never a worker's own branch, whatever the host reports.
const PROTECTED = new Set(['main', 'master', 'trunk', 'develop', 'development', 'release', 'head'])
const BRANCH = /^[A-Za-z0-9._/-]{1,200}$/

/**
 * A reported branch the coordinator accepts as a worker's own: a plain branch name, not a
 * protected or base branch. Null refuses the binding.
 */
export function acceptableWorkerBranch(
  reported: string | null,
  baseBranch: string | null
): string | null {
  const branch = reported?.replace(/^refs\/heads\//, '').trim() ?? ''
  const base = baseBranch?.replace(/^(refs\/heads\/|refs\/remotes\/[^/]+\/|origin\/)/, '') ?? null
  if (
    !BRANCH.test(branch) ||
    branch.startsWith('-') ||
    branch.startsWith('/') ||
    branch.endsWith('/') ||
    branch.includes('..') ||
    branch.endsWith('.lock') ||
    PROTECTED.has(branch.toLowerCase()) ||
    (base !== null && branch.toLowerCase() === base.toLowerCase())
  ) {
    return null
  }
  return branch
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

/**
 * The branch a remote start's worker works on, checked here: the branch a created worktree reports
 * in the start answer, or for a reused worktree its current branch read from the host. Null when
 * it is missing or not acceptable (protected, base, malformed), so pushes stay refused.
 */
export async function workerBranchForAnswer(
  runtime: Pick<OrcaRuntimeService, 'callOrchestrationWorkerServer'>,
  environmentId: string,
  answer: unknown,
  baseBranch: string | null
): Promise<string | null> {
  let reported = answeredWorktreeBranch(answer)
  const worktreeId = answeredWorktreeId(answer)
  if (reported === null && worktreeId !== null) {
    const shown = await runtime
      .callOrchestrationWorkerServer(
        environmentId,
        'worktree.show',
        { worktree: `id:${worktreeId}` },
        5_000
      )
      .catch(() => null)
    const worktree = isRecord(shown) ? shown.worktree : null
    reported = isRecord(worktree) && typeof worktree.branch === 'string' ? worktree.branch : null
  }
  return acceptableWorkerBranch(reported, baseBranch)
}

/** Work being restored onto a host (move/resume), which fetches before any launch token exists.
 *  Installed by move/resume; without it only placed work counts. */
type RestoringWork = (
  environmentId: string
) => Promise<Pick<HostWork, 'hostRepo' | 'callerWorktree'>[]>

let restoringWork: RestoringWork = async () => []

export function installRestoringHostWork(lookup: RestoringWork | null): void {
  restoringWork = lookup ?? (async () => [])
}

/**
 * For the credential gateway's host-git scope: the host's current pairing and the repos of the work placed on
 * or being restored to it; null when the host is not paired here any more.
 */
export async function gatewayHostDispatches(
  runtime: Pick<OrcaRuntimeService, 'getOrchestrationDb' | 'resolveOrchestrationWorkerServer'>,
  environmentId: string
): Promise<{
  peerFingerprint: string
  work: Pick<HostWork, 'hostRepo' | 'callerWorktree'>[]
} | null> {
  const server = await runtime.resolveOrchestrationWorkerServer(environmentId).catch(() => null)
  if (!server) {
    return null
  }
  rememberPairing(environmentId, server.peerFingerprint)
  const placed = hostGitWork(runtime.getOrchestrationDb(), environmentId).map(
    ({ hostRepo, callerWorktree }) => ({ hostRepo, callerWorktree })
  )
  return {
    peerFingerprint: server.peerFingerprint,
    work: [
      ...placed,
      // A pool pod cloning a waiting job's repo before the job runs.
      ...seedingHostRepos(environmentId).map((hostRepo) => ({ hostRepo, callerWorktree: null })),
      ...(await restoringWork(environmentId))
    ]
  }
}

// The pairing each host last answered under here, kept as servers are resolved.
const pairings = new Map<string, string>()

export function rememberPairing(environmentId: string, peerFingerprint: string): void {
  pairings.set(environmentId, peerFingerprint)
}

/**
 * Synchronous check the credential gateway makes per request: the host is still paired here under this
 * fingerprint (as last resolved) and has not left or been lost. Unknown answers false.
 */
export function hostPairedUnder(
  leaseState: (environmentId: string) => string | undefined,
  environmentId: string,
  peerFingerprint: string
): boolean {
  const state = leaseState(environmentId)
  return pairings.get(environmentId) === peerFingerprint && state !== 'left' && state !== 'lost'
}
