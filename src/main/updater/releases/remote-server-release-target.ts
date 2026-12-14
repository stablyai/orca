import {
  getVersionChannel,
  hasDedicatedReleaseRepo,
  normalizeTagToVersion
} from '../../../shared/updater/release-channel'
import { compareVersions, isPrereleaseVersion, isValidVersion } from './updater-fallback'
import { isPerfPrereleaseTag } from './updater-prerelease-feed'
import { isTagOldEnoughForDelay, validatePinnedInstallPolicy } from './updater-pinned-remote-target'
import { probeRemoteServerTagReadiness } from './updater-release-readiness'
import { isTeamUpdatesDisabled, managesUpdates } from './updater-release-policy'
import {
  effectiveTeamPolicyForServer,
  serverReleaseSelection,
  type RemoteServerPolicyContext,
  type RemoteServerReleaseDeps,
  type RemoteServerReleaseResolution,
  type RemoteServerTargetInfo,
  type ServerCheckOptions
} from './remote-server-release-policy'

export type RemoteServerTargetValidation =
  | RemoteServerReleaseResolution
  | {
      kind: 'refused'
      code: 'remote_update_policy_blocked' | 'remote_update_requested_version_unavailable'
    }

/** Whether a server on `currentVersion` already runs the requested release or a newer one. */
export function hasReachedRequestedTarget(requestedTag: string, currentVersion: string): boolean {
  const version = normalizeTagToVersion(requestedTag.trim())
  const current = currentVersion.trim()
  return (
    isValidVersion(version) && isValidVersion(current) && compareVersions(version, current) <= 0
  )
}

/** Checks one requested release against the policy the resolver applies; never substitutes another. */
export async function validateRemoteServerReleaseTarget(
  requestedTag: string,
  target: RemoteServerTargetInfo,
  options: ServerCheckOptions,
  policyContext: RemoteServerPolicyContext,
  deps: RemoteServerReleaseDeps = {}
): Promise<RemoteServerTargetValidation> {
  const currentVersion = target.currentVersion.trim()
  const version = normalizeTagToVersion(requestedTag.trim())
  const channel = getVersionChannel(version)
  if (!isValidVersion(version) || !channel || hasDedicatedReleaseRepo(channel)) {
    return { kind: 'refused', code: 'remote_update_requested_version_unavailable' }
  }
  if (hasReachedRequestedTarget(requestedTag, currentVersion)) {
    return { kind: 'not-available', delayedUpdate: null }
  }
  const effectiveTeam = effectiveTeamPolicyForServer(policyContext, currentVersion)
  if (isTeamUpdatesDisabled(effectiveTeam, currentVersion)) {
    return { kind: 'disabled' }
  }
  const selection = serverReleaseSelection(effectiveTeam, currentVersion, options, policyContext)
  const tag = `v${version}`
  // A perf selection drops the member delay, so like the resolver's perf filter it admits only perf builds.
  const channelAllowed = isPerfPrereleaseTag(tag)
    ? selection.isPerfCheck
    : !selection.isPerfCheck && (!isPrereleaseVersion(version) || selection.includePrerelease)
  if (
    !channelAllowed ||
    (managesUpdates(effectiveTeam) &&
      validatePinnedInstallPolicy(currentVersion, version, policyContext) !== 'allow')
  ) {
    return { kind: 'refused', code: 'remote_update_policy_blocked' }
  }
  if (
    selection.delayDays > 0 &&
    !(await isTagOldEnoughForDelay({
      currentVersion,
      tag,
      delayDays: selection.delayDays,
      includePrerelease: selection.includePrerelease,
      minimumVersion: selection.minimumVersion,
      hostPlatform: target.hostPlatform,
      installMode: target.installMode,
      distribution: target.distribution,
      fetchReleaseTags: deps.fetchReleaseTags,
      now: deps.now,
      signal: deps.signal
    }))
  ) {
    return { kind: 'refused', code: 'remote_update_requested_version_unavailable' }
  }
  const probeReadiness = deps.probeTagReadiness ?? probeRemoteServerTagReadiness
  const { readiness } = await probeReadiness(tag, target, deps.signal)
  if (readiness !== 'ready') {
    return { kind: readiness }
  }
  return { kind: 'target', targetTag: tag, delayedUpdate: null }
}
