<<<<<<< HEAD
import { app, net } from 'electron'
=======
import { mainSessionFetch } from '../../network/main-session-fetch'
>>>>>>> f3ba9f737172b9425c9da3a11b6c4c86387aad32
import { compareVersions, isValidVersion } from '../releases/updater-fallback'
import { recordRolloutPayload } from '../rollout/rollout-flags'
import { resolveTopoCloudOrigin } from '../../../shared/network/topo-cloud-build-urls'

export type NudgeConfig = {
  id: string
  minVersion?: string
  maxVersion?: string
}

export async function fetchNudge(): Promise<NudgeConfig | null> {
  try {
<<<<<<< HEAD
    // Topo Cloud derives it from the latest GitHub release, so a published release nudges open apps.
    const res = await net.fetch(
      `${resolveTopoCloudOrigin(process.env, app.isPackaged)}/whats-new/nudge.json`,
      {
        signal: AbortSignal.timeout(5000)
      }
    )
=======
    const res = await mainSessionFetch('https://orca.dev/whats-new/nudge.json', {
      signal: AbortSignal.timeout(5000)
    })
>>>>>>> f3ba9f737172b9425c9da3a11b6c4c86387aad32
    if (!res.ok) {
      return null
    }

    const json: unknown = await res.json()
    if (!json || typeof json !== 'object' || Array.isArray(json)) {
      return null
    }
    // Rides the campaign poll, independent of whether a nudge is active.
    void recordRolloutPayload(json)

    const { id, minVersion, maxVersion } = json as Record<string, unknown>
    if (typeof id !== 'string' || !id.trim()) {
      return null
    }

    if (minVersion === undefined && maxVersion === undefined) {
      return null
    }

    if (minVersion !== undefined && typeof minVersion !== 'string') {
      return null
    }
    if (maxVersion !== undefined && typeof maxVersion !== 'string') {
      return null
    }
    if (minVersion !== undefined && !isValidVersion(minVersion)) {
      return null
    }
    if (maxVersion !== undefined && !isValidVersion(maxVersion)) {
      return null
    }
    if (
      minVersion !== undefined &&
      maxVersion !== undefined &&
      compareVersions(minVersion, maxVersion) > 0
    ) {
      return null
    }

    return {
      id: id.trim(),
      minVersion,
      maxVersion
    }
  } catch {
    return null
  }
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
