import {
  isReleaseChannel,
  normalizeTagToVersion,
  type ReleaseChannel
} from '../../../shared/updater/release-channel'
import { normalizeUpdateDelayDays, updateDelayDaysToMs } from '../../../shared/updater/update-delay'
import type { DelayedUpdate, UpdateCheckOptions } from '../../../shared/updater/update-status-types'
import type { RemoteServerUpdateInstallMode } from '../../../shared/remote-runtime/host-catalog/remote-server-update'
import { REMOTE_SERVER_UPDATE_PINNED_CAPABILITY } from '../../../shared/remote-runtime/host-catalog/remote-server-update'
import type { RuntimeRpcResponse } from '../../../shared/remote-runtime/rpc/runtime-rpc-envelope'
import type { RuntimeStatus } from '../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import { getActiveTeamCapabilities } from '../../orca-profiles/cloud-auth/active-team-capabilities'
import type { UpdateCheckVariant } from '../lifecycle/updater-types'
import { getEmergencyUpdateFloor } from './updater-emergency-policy'
import { compareVersions, isPrereleaseVersion, isValidVersion } from './updater-fallback'
import { fetchLatestStableReleaseTag } from './updater-latest-stable-release'
import { fetchNewerReleaseTagsWithReadiness, isPerfPrereleaseTag } from './updater-prerelease-feed'
import { toDelayedUpdate } from './updater-release-delay'
import {
  applyEmergencyUpdateFloor,
  isTeamUpdatesDisabled,
  managesUpdates,
  releaseSelectionPolicy,
  requiredMinimumVersion,
  type TeamUpdatePolicy
} from './updater-release-policy'
import {
  isLinuxHeadlessServerTarget,
  ORCA_SERVER_SHA256SUMS_ASSET,
  probeRemoteServerTagReadiness,
  type PlatformManifestStatus
} from './updater-release-readiness'

export type RemoteServerPolicySettingsReader = {
  getSettings: () => { updateDelayDays?: unknown }
  getReleaseChannelOverride?: () => unknown
  getUI?: () => { releaseChannelOverride?: unknown }
}

export type RemoteServerPolicyContext = {
  teamPolicy?: TeamUpdatePolicy
  emergencyFloor: string | null
  memberChannel: ReleaseChannel | null
  getUpdateDelayDays: (() => number) | null
}

export type RemoteServerTargetInfo = {
  currentVersion: string
  hostPlatform?: NodeJS.Platform
  installMode?: RemoteServerUpdateInstallMode
}

export type RemoteServerReleaseResolution =
  | { kind: 'disabled' }
  | { kind: 'target'; targetTag: string; delayedUpdate: DelayedUpdate | null }
  | { kind: 'not-available'; delayedUpdate: DelayedUpdate | null }
  | { kind: 'not-ready' }
  | { kind: 'unavailable' }

export type RemoteServerReleaseDeps = {
  fetchReleaseTags?: typeof fetchNewerReleaseTagsWithReadiness
  fetchLatestStableTag?: typeof fetchLatestStableReleaseTag
  probeTagReadiness?: (
    tag: string,
    target: Pick<RemoteServerTargetInfo, 'hostPlatform' | 'installMode'>,
    signal?: AbortSignal
  ) => Promise<PlatformManifestStatus>
  now?: () => number
  signal?: AbortSignal
}

export function readTeamRemoteServerPolicyContext(
  settingsReader?: RemoteServerPolicySettingsReader | null
): RemoteServerPolicyContext {
  return {
    teamPolicy: getActiveTeamCapabilities()?.teamPolicy,
    emergencyFloor: getEmergencyUpdateFloor(),
    memberChannel: null,
    getUpdateDelayDays: settingsReader
      ? () => normalizeUpdateDelayDays(settingsReader.getSettings().updateDelayDays)
      : null
  }
}

export function readDesktopRemoteServerPolicyContext(
  settingsReader: RemoteServerPolicySettingsReader | null | undefined
): RemoteServerPolicyContext {
  const override = settingsReader?.getReleaseChannelOverride
    ? settingsReader.getReleaseChannelOverride()
    : settingsReader?.getUI?.().releaseChannelOverride
  return {
    teamPolicy: getActiveTeamCapabilities()?.teamPolicy,
    emergencyFloor: getEmergencyUpdateFloor(),
    memberChannel: isReleaseChannel(override) ? override : null,
    getUpdateDelayDays: settingsReader
      ? () => normalizeUpdateDelayDays(settingsReader.getSettings().updateDelayDays)
      : null
  }
}

export function effectiveTeamPolicyForServer(
  policyContext: RemoteServerPolicyContext,
  serverCurrentVersion: string
): TeamUpdatePolicy | undefined {
  return applyEmergencyUpdateFloor(
    policyContext.teamPolicy,
    policyContext.emergencyFloor,
    serverCurrentVersion
  )
}

/** Downgrades automatic support to manual when team policy is active on an unpinnable or disabled host. */
export function applyClientUpdatePolicyToStatus(
  status: RuntimeStatus,
  policyContext: RemoteServerPolicyContext
): RuntimeStatus {
  const support = status.remoteUpdateSupport
  if (!support?.automatic) {
    return status
  }
  const currentVersion = status.appVersion?.trim() ?? ''
  const effectiveTeam = effectiveTeamPolicyForServer(policyContext, currentVersion)
  if (!managesUpdates(effectiveTeam)) {
    return status
  }
  if (isTeamUpdatesDisabled(effectiveTeam)) {
    return {
      ...status,
      remoteUpdateSupport: { ...support, automatic: false, reason: 'updates-disabled-by-policy' }
    }
  }
  const supportsPinned = status.capabilities?.includes(REMOTE_SERVER_UPDATE_PINNED_CAPABILITY)
  if (!supportsPinned) {
    return {
      ...status,
      remoteUpdateSupport: { ...support, automatic: false, reason: 'pinned-update-unsupported' }
    }
  }
  return status
}

export function gateStatusResponseWithClientPolicy(
  response: RuntimeRpcResponse<RuntimeStatus>
): RuntimeRpcResponse<RuntimeStatus> {
  if (!response.ok) {
    return response
  }
  const gated = applyClientUpdatePolicyToStatus(
    response.result,
    readTeamRemoteServerPolicyContext()
  )
  return gated === response.result ? response : { ...response, result: gated }
}

export function rewriteStatusResultWithClientPolicy(result: Record<string, unknown>): boolean {
  const gated = applyClientUpdatePolicyToStatus(
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: applyClientUpdatePolicyToStatus reads only remoteUpdateSupport, appVersion, and capabilities defensively.
    result as unknown as RuntimeStatus,
    readTeamRemoteServerPolicyContext()
  )
  if (gated.remoteUpdateSupport === result.remoteUpdateSupport) {
    return false
  }
  result.remoteUpdateSupport = gated.remoteUpdateSupport
  return true
}

export function rewriteUpdaterStatusResultWithClientPolicy(
  result: Record<string, unknown>
): boolean {
  const support = result.support as RuntimeStatus['remoteUpdateSupport'] | undefined
  if (!support?.automatic) {
    return false
  }
  const gated = applyClientUpdatePolicyToStatus(
    {
      appVersion: typeof result.appVersion === 'string' ? result.appVersion : undefined,
      capabilities:
        result.pinnedVersionSupported === true ? [REMOTE_SERVER_UPDATE_PINNED_CAPABILITY] : [],
      remoteUpdateSupport: support
    } as RuntimeStatus,
    readTeamRemoteServerPolicyContext()
  )
  if (gated.remoteUpdateSupport === support) {
    return false
  }
  result.support = gated.remoteUpdateSupport
  return true
}

/** Stateless client check on updater.install: enforces disableUpdates and team version constraints. */
export function validatePinnedInstallPolicy(
  currentVersion: string,
  expectedVersion: string | undefined,
  policyContext: RemoteServerPolicyContext
): 'allow' | 'disabled' | 'policy-blocked' {
  const effectiveTeam = effectiveTeamPolicyForServer(policyContext, currentVersion)
  if (isTeamUpdatesDisabled(effectiveTeam)) {
    return 'disabled'
  }
  if (!managesUpdates(effectiveTeam)) {
    return 'allow'
  }
  const expected = expectedVersion?.trim()
  if (!expected || !isValidVersion(expected)) {
    return 'policy-blocked'
  }
  if (isValidVersion(currentVersion) && compareVersions(expected, currentVersion) <= 0) {
    return 'policy-blocked'
  }
  if (isPerfPrereleaseTag(expected)) {
    return 'policy-blocked'
  }
  if (effectiveTeam?.updateChannel === 'stable' && isPrereleaseVersion(expected)) {
    return 'policy-blocked'
  }
  const minimum = requiredMinimumVersion(effectiveTeam, currentVersion)
  return minimum && compareVersions(expected, minimum) < 0 ? 'policy-blocked' : 'allow'
}

export async function resolveRemoteServerReleaseTarget(
  target: RemoteServerTargetInfo,
  options: Pick<
    UpdateCheckOptions,
    'includePrerelease' | 'includePerfPrerelease' | 'ignoreUpdateDelay'
  >,
  policyContext: RemoteServerPolicyContext,
  deps: RemoteServerReleaseDeps = {}
): Promise<RemoteServerReleaseResolution> {
  const currentVersion = target.currentVersion.trim()
  if (!isValidVersion(currentVersion)) {
    return { kind: 'unavailable' }
  }
  const effectiveTeam = effectiveTeamPolicyForServer(policyContext, currentVersion)
  if (isTeamUpdatesDisabled(effectiveTeam)) {
    return { kind: 'disabled' }
  }
  const variant: UpdateCheckVariant = effectiveTeam?.updateChannel
    ? effectiveTeam.updateChannel === 'rc'
      ? 'prerelease'
      : 'default'
    : options.includePerfPrerelease
      ? 'perf'
      : options.includePrerelease || policyContext.memberChannel === 'rc'
        ? 'prerelease'
        : 'default'
  const selection = releaseSelectionPolicy({
    team: effectiveTeam,
    variant,
    version: currentVersion,
    includePrerelease: Boolean(options.includePrerelease) || variant === 'prerelease',
    memberChannel: policyContext.memberChannel,
    ignoreDelay: Boolean(options.ignoreUpdateDelay),
    getUpdateDelayDays: policyContext.getUpdateDelayDays
  })
  const now = (deps.now ?? Date.now)()
  const probeReadiness = deps.probeTagReadiness ?? probeRemoteServerTagReadiness
  const probeManifestStatus = (tag: string, signal?: AbortSignal) =>
    probeReadiness(tag, target, signal)
  const fetchTags = deps.fetchReleaseTags ?? fetchNewerReleaseTagsWithReadiness
  const result = await fetchTags(currentVersion, 1, {
    includePrerelease: selection.includePrerelease,
    ...(selection.isPerfCheck ? { releaseFilter: 'perf' as const } : {}),
    ...(selection.minimumVersion ? { minimumVersion: selection.minimumVersion } : {}),
    ...(selection.delayDays > 0
      ? { minReleaseAgeMs: updateDelayDaysToMs(selection.delayDays), now }
      : {}),
    probeManifestStatus,
    ...(target.hostPlatform ? { platform: target.hostPlatform } : {}),
    ...(isLinuxHeadlessServerTarget(target) ? { requiredAsset: ORCA_SERVER_SHA256SUMS_ASSET } : {}),
    skipDaemonProtocolHold: true,
    signal: deps.signal
  })
  const delayedUpdate = toDelayedUpdate(result.releaseDelay?.heldRelease, selection.delayDays)
  if (selection.delayDays > 0 && !result.releaseDelay) {
    return { kind: 'unavailable' }
  }
  if (result.tags[0]) {
    return { kind: 'target', targetTag: result.tags[0], delayedUpdate }
  }
  if (result.state === 'not-ready') {
    return result.lastGoodTag
      ? { kind: 'target', targetTag: result.lastGoodTag, delayedUpdate }
      : { kind: 'not-ready' }
  }
  if (
    result.state === 'unavailable' &&
    result.unavailableReason === 'manifest' &&
    !selection.includePrerelease
  ) {
    return { kind: 'unavailable' }
  }
  if (selection.isPerfCheck || selection.minimumVersion) {
    return result.state === 'no-newer'
      ? { kind: 'not-available', delayedUpdate }
      : { kind: 'unavailable' }
  }
  if (result.releaseDelay?.heldRelease) {
    return { kind: 'not-available', delayedUpdate }
  }
  // Atom feed timeout/outage with zero delay still falls back to /releases/latest for stable releases.
  const fetchLatest = deps.fetchLatestStableTag ?? fetchLatestStableReleaseTag
  const { tag: stableTag } = await fetchLatest(currentVersion, 0, {
    probeTagReadiness: probeManifestStatus,
    skipDaemonProtocolHold: true,
    signal: deps.signal
  })
  if (stableTag && compareVersions(normalizeTagToVersion(stableTag), currentVersion) > 0) {
    if (result.releaseDelay && !result.releaseDelay.isTagOldEnough(stableTag)) {
      return { kind: 'not-available', delayedUpdate }
    }
    return { kind: 'target', targetTag: stableTag, delayedUpdate }
  }
  return result.state === 'no-newer'
    ? { kind: 'not-available', delayedUpdate }
    : { kind: 'unavailable' }
}
