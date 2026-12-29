import { GitAdmissionScheduler } from '#shared/git/admission/git-admission-scheduler'
import { isPositiveSafeInteger } from '#shared/validation/positive-safe-integer'
import type {
  GitAdmissionGrant,
  GitAdmissionRequest
} from '#shared/git/admission/git-admission-state'
import { resolveGitAdmissionTier } from './git-operation-executor'

const maxConcurrent = Number(process.env.ORCA_GIT_MAX_CONCURRENCY)
const scheduler = new GitAdmissionScheduler(
  isPositiveSafeInteger(maxConcurrent) ? { maxConcurrent } : {}
)

export function acquireGitAdmission(request: GitAdmissionRequest): Promise<GitAdmissionGrant> {
  if (process.env.ORCA_GIT_ADMISSION_DISABLED === '1') {
    return Promise.resolve({ queueWaitMs: 0, release: () => {} })
  }
  return scheduler.acquire({ ...request, tier: resolveGitAdmissionTier(request.tier) })
}

/** A timed-out caller can settle before its child exits; the slot frees when the child does. */
export function releaseGitAdmissionAfter(
  termination: Promise<void> | null,
  grant: Pick<GitAdmissionGrant, 'release'>
): void {
  if (termination) {
    void termination.then(grant.release)
  } else {
    grant.release()
  }
}
