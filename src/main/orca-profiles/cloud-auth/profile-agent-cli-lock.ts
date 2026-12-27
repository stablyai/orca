import { dirname } from 'node:path'
import type {
  OrcaProfileCloudSummary,
  OrcaProfileSummary,
  OrcaProfileIndex
} from '../../../shared/orca-profiles/orca-profiles'
import { observeActiveTeamProfile } from './active-team-capabilities'

type CliLock = NonNullable<OrcaProfileCloudSummary['lastAgentCliLock']>
const pendingLocks = new Map<string, Map<string, CliLock>>()

export function retainAgentCliLock(
  indexPath: string,
  profile: OrcaProfileSummary,
  lock: CliLock,
  active: boolean
): void {
  const cloud = profile.cloud
  if (
    !cloud ||
    cloud.userId !== lock.userId ||
    cloud.cloudProfileId !== lock.cloudProfileId ||
    lock.mode === 'member' ||
    lock.mode === 'not_governed'
  ) {
    return
  }
  const locks = pendingLocks.get(indexPath) ?? new Map<string, CliLock>()
  locks.set(profile.id, lock)
  pendingLocks.set(indexPath, locks)
  cloud.lastAgentCliLock = lock
  if (active) {
    observeActiveTeamProfile(dirname(indexPath), profile)
  }
}

export function hasPendingAgentCliLock(indexPath: string, profileId: string): boolean {
  return pendingLocks.get(indexPath)?.has(profileId) === true
}

export function clearPendingAgentCliLocks(indexPath: string): void {
  pendingLocks.delete(indexPath)
}

export function restoreAgentCliLocks(indexPath: string, index: OrcaProfileIndex | null): void {
  for (const profile of index?.profiles ?? []) {
    const cloud = profile.cloud
    const pending = pendingLocks.get(indexPath)?.get(profile.id)
    if (
      cloud &&
      pending &&
      pending.userId === cloud.userId &&
      pending.cloudProfileId === cloud.cloudProfileId
    ) {
      cloud.lastAgentCliLock = pending
    }
    const lock = cloud?.lastAgentCliLock
    if (
      cloud &&
      lock !== undefined &&
      (!lock ||
        lock.profileId !== profile.id ||
        typeof cloud.userId !== 'string' ||
        !cloud.userId ||
        lock.userId !== cloud.userId ||
        typeof cloud.cloudProfileId !== 'string' ||
        !cloud.cloudProfileId ||
        lock.cloudProfileId !== cloud.cloudProfileId ||
        !['member', 'not_governed', 'unknown', 'off', 'remind', 'auto'].includes(lock.mode))
    ) {
      delete cloud.lastAgentCliLock
    }
  }
}
