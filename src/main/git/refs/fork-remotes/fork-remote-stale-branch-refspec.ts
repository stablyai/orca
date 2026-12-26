// Literal stale refspecs can fail the entire fetch; wildcard zero-match tolerance does not cover them.
import { remoteHasOrcaProvenance } from '../../remotes/worktree-push-target-cleanup'
import { extractExecError } from '../../command-runner/process-capture/exec-error'
import {
  buildNarrowForkFetchRefspec,
  getRemoteFetchRefspecs,
  refspecSource,
  removeStaleForkFetchRefspec,
  type GitExecFn
} from './fork-remote-refspec'

const MISSING_REMOTE_REF_PATTERN = /couldn't find remote ref (refs\/heads\/\S+)/

export function parseMissingForkBranchRef(stderr: string): string | null {
  return MISSING_REMOTE_REF_PATTERN.exec(stderr)?.[1] ?? null
}

// Git reports one missing ref per fetch; bound the repair loop.
const MAX_STALE_REFSPEC_REPAIR_ATTEMPTS = 20

/** Retry without a literal refspec whose source Git reports missing; only Orca-created remotes are repaired in config. */
export async function fetchForkRemoteWithStaleRefspecRepair(
  execGit: GitExecFn,
  repoPath: string,
  remoteName: string,
  runFetch: (refspecs?: string[]) => Promise<void>
): Promise<void> {
  let refspecs: string[] | undefined
  for (let attempt = 0; attempt < MAX_STALE_REFSPEC_REPAIR_ATTEMPTS; attempt += 1) {
    try {
      await runFetch(refspecs)
      return
    } catch (error) {
      const staleRef = parseMissingForkBranchRef(extractExecError(error).stderr)
      const staleBranch = staleRef?.replace(/^refs\/heads\//, '')
      if (!staleBranch) {
        throw error
      }
      if (await remoteHasOrcaProvenance(execGit, repoPath, remoteName)) {
        if (!(await removeStaleForkFetchRefspec(execGit, repoPath, remoteName, staleBranch))) {
          throw error
        }
        continue
      }
      const current = refspecs ?? (await getRemoteFetchRefspecs(execGit, repoPath, remoteName))
      const isStale = (refspec: string) => refspecSource(refspec) === staleRef
      if (!current.some(isStale)) {
        throw error
      }
      const tolerant = buildNarrowForkFetchRefspec(remoteName, staleBranch)
      refspecs = current.map((refspec) => (isStale(refspec) ? tolerant : refspec))
    }
  }
  throw new Error(`Exceeded stale fork-remote refspec repair attempts for "${remoteName}"`)
}
