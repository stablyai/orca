import type {
  ConnectCurrentOrcaProfileResult,
  OrcaProfileAuthStatus
} from '../../../shared/orca-profiles/orca-profiles'
import type { CloudSessionCommitOutcome } from '../cloud-session/profile-cloud-session-commit'

export function cloudConnectionResult(
  outcome: CloudSessionCommitOutcome,
  auth: () => OrcaProfileAuthStatus
): ConnectCurrentOrcaProfileResult {
  if (outcome.status === 'cancelled') {
    return { status: 'cancelled', auth: auth() }
  }
  if (outcome.status === 'refused') {
    return { status: 'failed', auth: auth(), error: outcome.error }
  }
  return {
    status: 'connected',
    auth: auth(),
    activeProfileId: outcome.list.activeProfileId,
    profiles: outcome.list.profiles
  }
}
