import {
  isReleaseChannel,
  normalizeTagToVersion,
  type ReleaseChannel
} from '#shared/updater/release-channel'
import { normalizeUpdateDelayDays, updateDelayDaysToMs } from '#shared/updater/update-delay'
import type { DelayedUpdate, UpdateCheckOptions } from '#shared/updater/update-status-types'
import type { UpdaterCodedMessage } from '#shared/updater/updater-failure-copy'
import type {
  RemoteServerUpdateDistribution,
  RemoteServerUpdateInstallMode
} from '#shared/remote-runtime/host-catalog/remote-server-update'
import { REMOTE_SERVER_UPDATE_PINNED_CAPABILITY } from '#shared/remote-runtime/host-catalog/remote-server-update'
import type { RuntimeRpcResponse } from '#shared/remote-runtime/rpc/runtime-rpc-envelope'
import type { RuntimeStatus } from '#shared/remote-runtime/session-graph/runtime-session-contracts'
import { getActiveTeamCapabilities } from '../../orca-profiles/cloud-auth/active-team-capabilities'
import type { UpdateCheckVariant } from '../lifecycle/updater-types'
import { getEmergencyUpdateFloor } from './updater-emergency-policy'
import { compareVersions, isValidVersion } from './updater-fallback'
import { fetchLatestStableReleaseTag } from './updater-latest-stable-release'
import {
  fetchNewerReleaseTagsWithReadiness,
  REMOTE_SERVER_FEED_WAIT_MS,
  type FetchNewerReleaseTagsResult
} from './updater-prerelease-feed'
import { toDelayedUpdate } from './updater-release-delay'
import {
  applyEmergencyUpdateFloor,
  isTeamUpdatesDisabled,
  managesUpdates,
  releaseSelectionPolicy,
  type TeamUpdatePolicy
} from './updater-release-policy'
import {
  getRemoteServerRequiredAsset,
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
  distribution?: RemoteServerUpdateDistribution
}

export type RemoteServerReleaseResolution =
  | { kind: 'disabled' }
  | { kind: 'target'; targetTag: string; delayedUpdate: DelayedUpdate | null }
  | { kind: 'not-available'; delayedUpdate: DelayedUpdate | null }
  | { kind: 'not-ready' }
  | { kind: 'unavailable'; codedFailure?: UpdaterCodedMessage }

export type RemoteServerReleaseDeps = {
  fetchReleaseTags?: typeof fetchNewerReleaseTagsWithReadiness
  fetchLatestStableTag?: typeof fetchLatestStableReleaseTag
  probeTagReadiness?: (
    tag: string,
    target: Pick<RemoteServerTargetInfo, 'hostPlatform' | 'installMode' | 'distribution'>,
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
    ...readTeamRemoteServerPolicyContext(settingsReader),
    memberChannel: isReleaseChannel(override) ? override : null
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

function manualReasonForClientPolicy(
  currentVersion: string,
  supportsPinned: boolean,
  policyContext: RemoteServerPolicyContext
): 'updates-disabled-by-policy' | 'pinned-update-unsupported' | null {
  const effectiveTeam = effectiveTeamPolicyForServer(policyContext, currentVersion)
  if (!managesUpdates(effectiveTeam)) {
    return null
  }
  return isTeamUpdatesDisabled(effectiveTeam, currentVersion)
    ? 'updates-disabled-by-policy'
    : supportsPinned
      ? null
      : 'pinned-update-unsupported'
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
  const reason = manualReasonForClientPolicy(
    status.appVersion?.trim() ?? '',
    status.capabilities?.includes(REMOTE_SERVER_UPDATE_PINNED_CAPABILITY) === true,
    policyContext
  )
  return reason
    ? { ...status, remoteUpdateSupport: { ...support, automatic: false, reason } }
    : status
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
  const rawSupport = result.support
  if (
    !rawSupport ||
    typeof rawSupport !== 'object' ||
    Array.isArray(rawSupport) ||
    !('automatic' in rawSupport) ||
    rawSupport.automatic !== true
  ) {
    return false
  }
  const reason = manualReasonForClientPolicy(
    typeof result.appVersion === 'string' ? result.appVersion.trim() : '',
    result.pinnedVersionSupported === true,
    readTeamRemoteServerPolicyContext()
  )
  if (reason) {
    result.support = { ...rawSupport, automatic: false, reason }
  }
  return reason !== null
}

export { validatePinnedInstallPolicy } from './updater-pinned-remote-target'

export type ServerCheckOptions = Pick<
  UpdateCheckOptions,
  'includePrerelease' | 'includePerfPrerelease' | 'ignoreUpdateDelay'
>

export function serverReleaseSelection(
  effectiveTeam: TeamUpdatePolicy | undefined,
  currentVersion: string,
  options: ServerCheckOptions,
  policyContext: RemoteServerPolicyContext
): ReturnType<typeof releaseSelectionPolicy> {
  const variant: UpdateCheckVariant = effectiveTeam?.updateChannel
    ? effectiveTeam.updateChannel === 'rc'
      ? 'prerelease'
      : 'default'
    : options.includePerfPrerelease
      ? 'perf'
      : options.includePrerelease || policyContext.memberChannel === 'rc'
        ? 'prerelease'
        : 'default'
  return releaseSelectionPolicy({
    team: effectiveTeam,
    variant,
    version: currentVersion,
    includePrerelease: Boolean(options.includePrerelease) || variant === 'prerelease',
    memberChannel: policyContext.memberChannel,
    ignoreDelay: Boolean(options.ignoreUpdateDelay),
    getUpdateDelayDays: policyContext.getUpdateDelayDays
  })
}

/** What the listed releases already decide; null leaves it to the latest stable release. */
function targetFromReleaseTags(
  result: FetchNewerReleaseTagsResult,
  selection: ReturnType<typeof releaseSelectionPolicy>,
  currentVersion: string,
  delayedUpdate: DelayedUpdate | null
): RemoteServerReleaseResolution | null {
  const unavailable = (): RemoteServerReleaseResolution =>
    result.state === 'unavailable' && result.codedFailure
      ? { kind: 'unavailable', codedFailure: result.codedFailure }
      : { kind: 'unavailable' }
  if (selection.delayDays > 0 && !result.releaseDelay) {
    return unavailable()
  }
  if (result.tags[0]) {
    return { kind: 'target', targetTag: result.tags[0], delayedUpdate }
  }
  if (result.state === 'not-ready') {
    return result.lastGoodTag &&
      compareVersions(normalizeTagToVersion(result.lastGoodTag), currentVersion) > 0
      ? { kind: 'target', targetTag: result.lastGoodTag, delayedUpdate }
      : { kind: 'not-ready' }
  }
  if (
    result.state === 'unavailable' &&
    result.unavailableReason === 'manifest' &&
    !selection.includePrerelease
  ) {
    return unavailable()
  }
  if (selection.isPerfCheck || selection.minimumVersion) {
    return result.state === 'no-newer' ? { kind: 'not-available', delayedUpdate } : unavailable()
  }
  if (
    result.releaseDelay?.heldRelease ||
    (result.state === 'no-newer' && (selection.includePrerelease || result.hadChannelCandidates))
  ) {
    return { kind: 'not-available', delayedUpdate }
  }
  return null
}

function targetFromStableRelease(
  { tag: stableTag, notReadyTag }: Awaited<ReturnType<typeof fetchLatestStableReleaseTag>>,
  releaseDelay: FetchNewerReleaseTagsResult['releaseDelay'],
  currentVersion: string,
  delayedUpdate: DelayedUpdate | null
): RemoteServerReleaseResolution {
  if (notReadyTag) {
    return releaseDelay && !releaseDelay.isTagOldEnough(notReadyTag)
      ? { kind: 'not-available', delayedUpdate }
      : { kind: 'not-ready' }
  }
  if (stableTag && compareVersions(normalizeTagToVersion(stableTag), currentVersion) > 0) {
    if (releaseDelay && !releaseDelay.isTagOldEnough(stableTag)) {
      return { kind: 'not-available', delayedUpdate }
    }
    return { kind: 'target', targetTag: stableTag, delayedUpdate }
  }
  return { kind: 'unavailable' }
}

export async function resolveRemoteServerReleaseTarget(
  target: RemoteServerTargetInfo,
  options: ServerCheckOptions,
  policyContext: RemoteServerPolicyContext,
  deps: RemoteServerReleaseDeps = {}
): Promise<RemoteServerReleaseResolution> {
  const currentVersion = target.currentVersion.trim()
  if (!isValidVersion(currentVersion)) {
    return { kind: 'unavailable' }
  }
  const effectiveTeam = effectiveTeamPolicyForServer(policyContext, currentVersion)
  if (isTeamUpdatesDisabled(effectiveTeam, currentVersion)) {
    return { kind: 'disabled' }
  }
  const selection = serverReleaseSelection(effectiveTeam, currentVersion, options, policyContext)
  const now = (deps.now ?? Date.now)()
  const probeReadiness = deps.probeTagReadiness ?? probeRemoteServerTagReadiness
  const probeManifestStatus = (tag: string, signal?: AbortSignal) =>
    probeReadiness(tag, target, signal)
  const fetchTags = deps.fetchReleaseTags ?? fetchNewerReleaseTagsWithReadiness
  const requiredAsset = getRemoteServerRequiredAsset(target)
  const result = await fetchTags(currentVersion, 1, {
    includePrerelease: selection.includePrerelease,
    ...(selection.isPerfCheck ? { releaseFilter: 'perf' as const } : {}),
    ...(selection.minimumVersion ? { minimumVersion: selection.minimumVersion } : {}),
    ...(selection.delayDays > 0
      ? { minReleaseAgeMs: updateDelayDaysToMs(selection.delayDays), now }
      : {}),
    probeManifestStatus,
    ...(target.hostPlatform ? { platform: target.hostPlatform } : {}),
    ...(requiredAsset ? { requiredAsset } : {}),
    skipDaemonProtocolHold: true,
    failOnHistoryError: true,
    feedWaitMs: REMOTE_SERVER_FEED_WAIT_MS,
    signal: deps.signal
  })
  const delayedUpdate = toDelayedUpdate(result.releaseDelay?.heldRelease, selection.delayDays)
  const fromTags = targetFromReleaseTags(result, selection, currentVersion, delayedUpdate)
  if (fromTags) {
    return fromTags
  }
  // Atom feed timeout/outage with zero delay still falls back to /releases/latest for stable releases.
  const fetchLatest = deps.fetchLatestStableTag ?? fetchLatestStableReleaseTag
  const latest = await fetchLatest(currentVersion, 0, {
    probeTagReadiness: probeManifestStatus,
    skipDaemonProtocolHold: true,
    signal: deps.signal
  })
  return targetFromStableRelease(latest, result.releaseDelay, currentVersion, delayedUpdate)
}
