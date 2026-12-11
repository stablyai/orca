import { hasAppEnvironment } from '../../../shared/app-lifecycle/app-environment'
import type { RemoteServerUpdateSupport } from '../../../shared/remote-runtime/host-catalog/remote-server-update'
import { MAIN_RELEASE_REPO, normalizeTagToVersion } from '../../../shared/updater/release-channel'
import { updateDelayDaysToMs } from '../../../shared/updater/update-delay'
import type { DelayedUpdate, UpdateStatus } from '../../../shared/updater/update-status-types'
import { updaterCodedMessage } from '../../../shared/updater/updater-failure-copy'
import {
  getActiveTeamCapabilities,
  onTeamCapabilitiesInvalidated
} from '../../orca-profiles/cloud-auth/active-team-capabilities'
import { getMainHttpClient } from '../../network/http-client'
import {
  getEmergencyUpdateFloor,
  watchEmergencyUpdateFloor
} from '../../updater/releases/updater-emergency-policy'
import { compareVersions, isPrereleaseVersion } from '../../updater/releases/updater-fallback'
import {
  applyEmergencyUpdateFloor,
  isTeamUpdatesDisabled,
  managesUpdates,
  releaseSelectionPolicy,
  validatePinnedInstallPolicy,
  type TeamUpdatePolicy
} from '../../updater/releases/updater-release-policy'
import { resolveOrcadReleaseBaseUrl } from './orcad-release-source'

export const REMOTE_UPDATE_SERVER_POLICY_BLOCKED_CODE = 'remote_update_server_policy_blocked'

const RELEASE_AGE_FETCH_TIMEOUT_MS = 8_000

export type OrcadUpdatePolicyFetch = (input: string, init?: RequestInit) => Promise<Response>

export type OrcadPinnedVersionVerdict =
  | 'allow'
  | 'blocked'
  | 'age-unknown'
  | { delayed: DelayedUpdate }

export function orcadTeamUpdatePolicy(appVersion: string): TeamUpdatePolicy | undefined {
  return applyEmergencyUpdateFloor(
    getActiveTeamCapabilities()?.teamPolicy,
    getEmergencyUpdateFloor(),
    appVersion
  )
}

export function watchOrcadEmergencyFloor(): () => void {
  let syncEmergencyFloor: ((governed: boolean) => void) | null = null
  const sync = (): void => {
    const governed = getActiveTeamCapabilities() !== undefined
    if (!syncEmergencyFloor && governed && hasAppEnvironment()) {
      syncEmergencyFloor = watchEmergencyUpdateFloor(() => undefined)
    }
    syncEmergencyFloor?.(governed)
  }
  const unsubscribe = onTeamCapabilitiesInvalidated(sync)
  sync()
  return () => {
    unsubscribe()
    syncEmergencyFloor?.(false)
  }
}

const POLICY_BLOCKED_STATUS_MESSAGE =
  "This server's administrator policy does not allow this update."

export function orcadPolicyErrorStatus(message: string): { message: string; retryable: boolean } {
  return message === REMOTE_UPDATE_SERVER_POLICY_BLOCKED_CODE
    ? { message: POLICY_BLOCKED_STATUS_MESSAGE, retryable: false }
    : { message, retryable: true }
}

export function orcadRemoteUpdateSupport(
  appVersion: string,
  availableSupport: RemoteServerUpdateSupport
): RemoteServerUpdateSupport {
  return isTeamUpdatesDisabled(orcadTeamUpdatePolicy(appVersion), appVersion)
    ? {
        installMode: availableSupport.installMode,
        automatic: false,
        reason: 'disabled-by-host-policy'
      }
    : availableSupport
}

export async function resolveOrcadPolicyCheckStatus(
  appVersion: string,
  targetTag: string,
  fetchFn: OrcadUpdatePolicyFetch | undefined,
  signal: AbortSignal
): Promise<UpdateStatus | null> {
  const verdict = await checkOrcadPinnedVersion(appVersion, targetTag, { fetch: fetchFn, signal })
  signal.throwIfAborted()
  if (verdict === 'allow') {
    return null
  }
  if (verdict === 'blocked') {
    throw new Error(REMOTE_UPDATE_SERVER_POLICY_BLOCKED_CODE)
  }
  if (verdict === 'age-unknown') {
    return {
      state: 'error',
      ...updaterCodedMessage('updateServerUnreachable'),
      retryable: true,
      userInitiated: true
    }
  }
  return { state: 'not-available', userInitiated: true, delayedUpdate: verdict.delayed }
}

export function assertOrcadPinnedVersionAllowed(
  appVersion: string,
  version: string | undefined
): void {
  const trimmed = version?.trim()
  const normalized = trimmed ? normalizeTagToVersion(trimmed) : undefined
  if (
    validatePinnedInstallPolicy(appVersion, normalized, {
      teamPolicy: getActiveTeamCapabilities()?.teamPolicy,
      emergencyFloor: getEmergencyUpdateFloor()
    }) !== 'allow'
  ) {
    throw new Error(REMOTE_UPDATE_SERVER_POLICY_BLOCKED_CODE)
  }
}

export async function assertOrcadInstallAllowed(
  appVersion: string,
  version: string,
  fetchFn: OrcadUpdatePolicyFetch | undefined,
  signal: AbortSignal
): Promise<void> {
  const verdict = await checkOrcadPinnedVersion(appVersion, version, { fetch: fetchFn, signal })
  signal.throwIfAborted()
  if (verdict !== 'allow') {
    throw new Error(REMOTE_UPDATE_SERVER_POLICY_BLOCKED_CODE)
  }
}

async function fetchReleasePublishedAtMs(
  tag: string,
  fetchFn: OrcadUpdatePolicyFetch,
  signal?: AbortSignal
): Promise<number | null> {
  const { fixtureOrigin } = resolveOrcadReleaseBaseUrl()
  const base = fixtureOrigin ?? 'https://api.github.com'
  const url = `${base}/repos/${MAIN_RELEASE_REPO}/releases/tags/${encodeURIComponent(tag)}`
  try {
    const timeout = AbortSignal.timeout(RELEASE_AGE_FETCH_TIMEOUT_MS)
    const response = await fetchFn(url, {
      headers: {
        Accept: 'application/vnd.github+json',
        'User-Agent': 'Orca'
      },
      signal: signal ? AbortSignal.any([signal, timeout]) : timeout
    })
    if (!response.ok) {
      await response.body?.cancel().catch(() => undefined)
      return null
    }
    const body: unknown = await response.json()
    if (
      typeof body !== 'object' ||
      body === null ||
      ('draft' in body && body.draft === true) ||
      !('published_at' in body) ||
      typeof body.published_at !== 'string'
    ) {
      return null
    }
    const publishedAtMs = Date.parse(body.published_at)
    return Number.isFinite(publishedAtMs) ? publishedAtMs : null
  } catch {
    return null
  }
}

export async function checkOrcadPinnedVersion(
  appVersion: string,
  version: string | undefined,
  options?: {
    fetch?: OrcadUpdatePolicyFetch
    now?: () => number
    signal?: AbortSignal
  }
): Promise<OrcadPinnedVersionVerdict> {
  const teamPolicy = getActiveTeamCapabilities()?.teamPolicy
  const emergencyFloor = getEmergencyUpdateFloor()
  const effectiveTeam = applyEmergencyUpdateFloor(teamPolicy, emergencyFloor, appVersion)
  if (!managesUpdates(effectiveTeam)) {
    return 'allow'
  }
  const trimmed = version?.trim()
  const normalized = trimmed ? normalizeTagToVersion(trimmed) : undefined
  if (
    validatePinnedInstallPolicy(appVersion, normalized, { teamPolicy, emergencyFloor }) !==
      'allow' ||
    !normalized
  ) {
    return 'blocked'
  }
  const selection = releaseSelectionPolicy({
    team: effectiveTeam,
    variant: 'default',
    version: appVersion,
    includePrerelease: isPrereleaseVersion(normalized),
    memberChannel: null,
    ignoreDelay: false,
    getUpdateDelayDays: null
  })
  if (
    selection.delayDays <= 0 ||
    (selection.minimumVersion !== undefined &&
      compareVersions(normalized, selection.minimumVersion) === 0)
  ) {
    return 'allow'
  }
  const fetchFn: OrcadUpdatePolicyFetch =
    options?.fetch ?? ((url, init) => getMainHttpClient().fetch(url, init))
  const publishedAtMs = await fetchReleasePublishedAtMs(`v${normalized}`, fetchFn, options?.signal)
  if (publishedAtMs === null) {
    return 'age-unknown'
  }
  const delayMs = updateDelayDaysToMs(selection.delayDays)
  const nowMs = (options?.now ?? Date.now)()
  if (publishedAtMs <= nowMs - delayMs) {
    return 'allow'
  }
  return {
    delayed: {
      version: normalized,
      releasedAt: new Date(publishedAtMs).toISOString(),
      availableAt: new Date(publishedAtMs + delayMs).toISOString(),
      delayDays: selection.delayDays
    }
  }
}
