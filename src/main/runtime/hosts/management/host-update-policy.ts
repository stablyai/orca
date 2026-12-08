import {
  MAIN_RELEASE_REPO,
  normalizeTagToVersion
} from '../../../../shared/updater/release-channel'
import { updateDelayDaysToMs } from '../../../../shared/updater/update-delay'
import { getManagedPolicyState } from '../../../orca-profiles/managed-policy/managed-policy-state'
import { validatePinnedInstallPolicy } from '../../../updater/releases/updater-pinned-install-policy'
import {
  isTeamUpdatesDisabled,
  requiredMinimumVersion,
  type TeamUpdatePolicy
} from '../../../updater/releases/updater-release-policy'

export const REMOTE_UPDATE_SERVER_POLICY_BLOCKED_CODE = 'remote_update_server_policy_blocked'

const RELEASE_AGE_FETCH_TIMEOUT_MS = 8_000

export type HostUpdatePolicyFetch = (input: string, init?: RequestInit) => Promise<Response>

/** Derives this host's update policy from its OS-managed machine policy, or 'invalid' to fail closed. */
export function hostUpdatePolicy(): TeamUpdatePolicy | 'invalid' | undefined {
  const state = getManagedPolicyState()
  if (state.status === 'invalid') {
    return 'invalid'
  }
  if (state.status !== 'active' || !state.policy.updates) {
    return undefined
  }
  const { disableUpdates, updateChannel, minimumVersion, updateDelayDays } = state.policy.updates
  return {
    orgIds: [],
    ...(disableUpdates ? { disableUpdates: true } : {}),
    ...(updateChannel ? { updateChannel } : {}),
    ...(minimumVersion ? { minimumVersion } : {}),
    ...(updateDelayDays !== undefined ? { updateDelayDays } : {})
  }
}

export function isHostUpdatesDisabledByPolicy(currentVersion: string): boolean {
  const policy = hostUpdatePolicy()
  if (policy === 'invalid') {
    return true
  }
  return policy !== undefined && isTeamUpdatesDisabled(policy, currentVersion)
}

async function fetchReleasePublishedAtMs(
  tag: string,
  fetchFn: HostUpdatePolicyFetch
): Promise<number | null> {
  const url = `https://api.github.com/repos/${MAIN_RELEASE_REPO}/releases/tags/${encodeURIComponent(tag)}`
  try {
    const response = await fetchFn(url, {
      headers: {
        Accept: 'application/vnd.github+json',
        'User-Agent': 'Orca'
      },
      signal: AbortSignal.timeout(RELEASE_AGE_FETCH_TIMEOUT_MS)
    })
    if (!response.ok) {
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

export async function assertHostUpdateAllowed(
  currentVersion: string,
  version: string | undefined,
  options?: {
    fetch?: HostUpdatePolicyFetch
    now?: () => number
  }
): Promise<void> {
  const policy = hostUpdatePolicy()
  if (policy === undefined) {
    return
  }
  if (policy === 'invalid') {
    throw new Error(REMOTE_UPDATE_SERVER_POLICY_BLOCKED_CODE)
  }

  const trimmed = version?.trim()
  const normalizedVersion = trimmed ? normalizeTagToVersion(trimmed) : undefined
  const verdict = validatePinnedInstallPolicy(currentVersion, normalizedVersion, {
    teamPolicy: policy,
    emergencyFloor: null
  })
  if (verdict !== 'allow' || !normalizedVersion) {
    throw new Error(REMOTE_UPDATE_SERVER_POLICY_BLOCKED_CODE)
  }

  const delayDays = policy.updateDelayDays ?? 0
  if (delayDays <= 0 || requiredMinimumVersion(policy, currentVersion) !== undefined) {
    return
  }

  const fetchFn = options?.fetch ?? globalThis.fetch
  const publishedAtMs = await fetchReleasePublishedAtMs(`v${normalizedVersion}`, fetchFn)
  const nowMs = (options?.now ?? Date.now)()
  if (publishedAtMs === null || publishedAtMs > nowMs - updateDelayDaysToMs(delayDays)) {
    throw new Error(REMOTE_UPDATE_SERVER_POLICY_BLOCKED_CODE)
  }
}
