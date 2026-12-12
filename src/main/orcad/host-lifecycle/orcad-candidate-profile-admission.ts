import { setTimeout as delay } from 'node:timers/promises'
import { orcadCandidateUncommitted } from './orcad-supervisor-channel'
import { ProfileStateAccessError } from '../../persistence/profile-state/access/profile-state-access-error'

/** Long enough for the supervisor to see this candidate's instance lock and end its reservation. */
const CANDIDATE_ADMISSION_WAIT_MS = 10_000
const CANDIDATE_ADMISSION_RETRY_MS = 50

/**
 * Any other server is admitted or refused at once, as before. For an uncommitted candidate, the
 * supervisor admits no server to the profile from before its snapshot until this candidate
 * holds the instance lock, so no other server can own the profile in between. The candidate's own
 * admission therefore waits for that reservation to end instead of failing on it.
 */
export async function admitOrcadToProfile<T>(admit: () => T): Promise<T> {
  if (!orcadCandidateUncommitted()) {
    return admit()
  }
  const deadline = performance.now() + CANDIDATE_ADMISSION_WAIT_MS
  for (;;) {
    try {
      return admit()
    } catch (error) {
      if (!(error instanceof ProfileStateAccessError) || performance.now() >= deadline) {
        throw error
      }
      await delay(CANDIDATE_ADMISSION_RETRY_MS)
    }
  }
}
