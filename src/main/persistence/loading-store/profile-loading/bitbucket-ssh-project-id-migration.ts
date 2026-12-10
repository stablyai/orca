import type { PersistedState } from '../../../../shared/orca-profiles/persisted-state-types'
import {
  foldBitbucketSshProjectId,
  foldBitbucketSshRemoteKey
} from '../../../../shared/project/host-setup/bitbucket-host-fold'

/** Re-key profiles saved while ssh.bitbucket.org remotes keyed their own project, so the catalog and
 * bot bindings move together instead of waiting for the next remote probe. Idempotent. */
export function migrateBitbucketSshProjectIds(
  state: Pick<PersistedState, 'repos' | 'bots'>
): boolean {
  let changed = false
  for (const repo of state.repos) {
    const identity = repo.gitRemoteIdentity
    if (!identity) {
      continue
    }
    const canonicalKey = foldBitbucketSshRemoteKey(identity.canonicalKey)
    if (canonicalKey !== identity.canonicalKey) {
      repo.gitRemoteIdentity = { ...identity, canonicalKey }
      changed = true
    }
  }
  for (const bot of state.bots ?? []) {
    const projectId = bot.projectId ? foldBitbucketSshProjectId(bot.projectId) : bot.projectId
    if (projectId !== bot.projectId) {
      bot.projectId = projectId
      changed = true
    }
  }
  return changed
}
