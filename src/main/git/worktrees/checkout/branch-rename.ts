import {
  BranchNamespaceConflictError,
  getBranchConflictKindStrictViaExec
} from '../../refs/resolution/repo-branch-conflict'
import {
  isNoUpstreamError,
  stripCredentialsFromMessage
} from '../../../../shared/git/remotes/git-remote-error'
import {
  resolveEffectiveGitUpstream,
  type GitCommandRunner
} from '../../../../shared/git/remotes/git-effective-upstream'

export type GitExec = GitCommandRunner

export type BranchUpstreamProbe =
  | { outcome: 'has-upstream' }
  | { outcome: 'no-upstream' }
  | { outcome: 'probe-failed'; message: string }

/** Auto-renaming a branch with an effective upstream can strand its remote branch and open review. */
export async function probeBranchUpstream(exec: GitExec): Promise<BranchUpstreamProbe> {
  try {
    const upstream = await resolveEffectiveGitUpstream(exec)
    return { outcome: upstream !== null ? 'has-upstream' : 'no-upstream' }
  } catch (error) {
    if (isNoUpstreamError(error)) {
      return { outcome: 'no-upstream' }
    }
    // Probe failures prove neither presence nor absence; keep renaming retryable and scrub UI diagnostics.
    return {
      outcome: 'probe-failed',
      message: stripCredentialsFromMessage(error instanceof Error ? error.message : String(error))
    }
  }
}

async function localBranchExists(exec: GitExec, branch: string): Promise<boolean> {
  try {
    await exec(['show-ref', '--verify', '--quiet', `refs/heads/${branch}`])
    return true
  } catch {
    return false
  }
}

/** Workspace creation's rule: a fetched remote branch of the name is taken too, or the first push collides. */
export async function publishableBranchNameTaken(exec: GitExec, branch: string): Promise<boolean> {
  let conflict: Awaited<ReturnType<typeof getBranchConflictKindStrictViaExec>>
  try {
    conflict = await getBranchConflictKindStrictViaExec(exec, branch)
  } catch (error) {
    // A namespace clash (e.g. `fix` beside `fix/x`) makes the name uncreatable or unpushable.
    if (error instanceof BranchNamespaceConflictError) {
      return true
    }
    // Why: a failed probe proves nothing; calling every name taken would settle the rename as no-distinct-name.
    throw error
  }
  // A Git command that failed (e.g. `git remote`) leaves the name undecided, not free.
  if (conflict === 'unknown') {
    throw new Error(`Could not check whether branch ${branch} is taken`)
  }
  return conflict !== null
}

/** Apply compute to suffixed leaves (-2, -3, …) until free in every repo, excluding currentBranch. */
export async function resolveUniqueBranchName(
  execs: readonly GitExec[],
  leaf: string,
  compute: (leaf: string) => string,
  currentBranch: string,
  isTaken: (exec: GitExec, candidate: string) => Promise<boolean> = localBranchExists,
  maxAttempts = 100
): Promise<string | null> {
  const isAvailable = async (candidate: string): Promise<boolean> =>
    candidate === currentBranch ||
    !(await Promise.all(execs.map((exec) => isTaken(exec, candidate)))).includes(true)

  const first = compute(leaf)
  if (await isAvailable(first)) {
    return first
  }
  for (let suffix = 2; suffix <= maxAttempts; suffix += 1) {
    const candidate = compute(`${leaf}-${suffix}`)
    if (await isAvailable(candidate)) {
      return candidate
    }
  }
  return null
}

export async function renameCurrentBranch(exec: GitExec, newBranch: string): Promise<void> {
  await exec(['branch', '-m', newBranch])
}
