import { mainSessionFetch } from '../../network/main-session-fetch'
import { compareVersions, isValidVersion } from '../releases/updater-fallback'
import { recordRolloutPayload } from '../rollout/rollout-flags'

export type NudgeConfig = {
  id: string
  minVersion?: string
  maxVersion?: string
}

export type NudgeFetchResult = {
  nudge: NudgeConfig | null
  ok: boolean
}

let inFlightNudgeFetch: Promise<NudgeFetchResult> | null = null

function parseNudgeConfig(json: Record<string, unknown>): NudgeConfig | null {
  const { id, minVersion, maxVersion } = json
  if (typeof id !== 'string' || !id.trim()) {
    return null
  }
  if (minVersion === undefined && maxVersion === undefined) {
    return null
  }
  if (minVersion !== undefined && (typeof minVersion !== 'string' || !isValidVersion(minVersion))) {
    return null
  }
  if (maxVersion !== undefined && (typeof maxVersion !== 'string' || !isValidVersion(maxVersion))) {
    return null
  }
  if (
    minVersion !== undefined &&
    maxVersion !== undefined &&
    compareVersions(minVersion, maxVersion) > 0
  ) {
    return null
  }
  return { id: id.trim(), minVersion, maxVersion }
}

async function runNudgeFetch(): Promise<NudgeFetchResult> {
  try {
    const res = await mainSessionFetch('https://orca.dev/whats-new/nudge.json', {
      signal: AbortSignal.timeout(5000)
    })
    if (!res.ok) {
      return { nudge: null, ok: false }
    }
    const json: unknown = await res.json()
    if (!json || typeof json !== 'object' || Array.isArray(json)) {
      return { nudge: null, ok: false }
    }
    // Rides the campaign poll, independent of whether a nudge is active.
    await recordRolloutPayload(json)
    return { nudge: parseNudgeConfig(json as Record<string, unknown>), ok: true }
  } catch {
    return { nudge: null, ok: false }
  }
}

/** Single-flight campaign fetch shared between UpdaterNudge and clean birth proof. */
export function fetchNudgeWithStatus(): Promise<NudgeFetchResult> {
  if (!inFlightNudgeFetch) {
    inFlightNudgeFetch = runNudgeFetch().finally(() => {
      inFlightNudgeFetch = null
    })
  }
  return inFlightNudgeFetch
}

export function fetchNudge(): Promise<NudgeConfig | null> {
  return fetchNudgeWithStatus().then((result) => result.nudge)
}

export function versionMatchesRange(
  appVersion: string,
  range: { minVersion?: string; maxVersion?: string }
): boolean {
  if (range.minVersion !== undefined && compareVersions(appVersion, range.minVersion) < 0) {
    return false
  }
  if (range.maxVersion !== undefined && compareVersions(appVersion, range.maxVersion) > 0) {
    return false
  }
  return true
}

export function shouldApplyNudge(args: {
  nudge: NudgeConfig
  appVersion: string
  pendingUpdateNudgeId: string | null
  dismissedUpdateNudgeId: string | null
}): boolean {
  const { nudge, appVersion, pendingUpdateNudgeId, dismissedUpdateNudgeId } = args

  if (nudge.id === pendingUpdateNudgeId || nudge.id === dismissedUpdateNudgeId) {
    return false
  }

  return versionMatchesRange(appVersion, nudge)
}
