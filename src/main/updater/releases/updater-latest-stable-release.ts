import { PROTOCOL_VERSION } from '../../daemon/protocol/daemon-protocol-version'
import { normalizeTagToVersion } from '../../../shared/updater/release-channel'
import { compareVersions, isPrereleaseVersion, isValidVersion } from './updater-fallback'
import {
  getPlatformManifestStatus,
  requestReleaseHead,
  type PlatformManifestStatus
} from './updater-release-readiness'
import { raceWithAbort } from './updater-release-delay'
import { isHeldForDaemonProtocol } from './updater-daemon-protocol-hold'
import { describeFetchDiagnostic } from '../lifecycle/updater-check-diagnostic'

const LATEST_RELEASE_URL = 'https://github.com/stablyai/orca/releases/latest'
type LatestReleaseLookup = { tag: string | null; detail?: string }
let inFlightLatestReleaseTag: Promise<LatestReleaseLookup> | null = null

async function resolveLatestStableTagName(signal?: AbortSignal): Promise<LatestReleaseLookup> {
  if (signal?.aborted) {
    return { tag: null }
  }
  const existing = inFlightLatestReleaseTag
  if (existing) {
    return (await raceWithAbort(existing, signal)) ?? { tag: null }
  }
  const load = (async (): Promise<LatestReleaseLookup> => {
    try {
      let headError: string | undefined
      // Resolve only the release-page redirect; installer redirects continue on to signed storage URLs.
      const response = await requestReleaseHead(
        LATEST_RELEASE_URL,
        'manual',
        undefined,
        (detail) => {
          headError = detail
        }
      )
      if (!response) {
        return { tag: null, ...(headError ? { detail: headError } : {}) }
      }
      if (!response.redirectUrl || response.statusCode < 300 || response.statusCode >= 400) {
        return { tag: null, detail: `HTTP ${response.statusCode} fetching ${LATEST_RELEASE_URL}` }
      }
      const target = new URL(response.redirectUrl, LATEST_RELEASE_URL)
      const match = target.pathname.match(/^\/stablyai\/orca\/releases\/tag\/([^/]+)$/)
      if (target.origin !== 'https://github.com' || !match) {
        return { tag: null }
      }
      const tag = decodeURIComponent(match[1])
      const version = normalizeTagToVersion(tag)
      return !isValidVersion(version) || isPrereleaseVersion(version) ? { tag: null } : { tag }
    } catch (err) {
      return { tag: null, detail: describeFetchDiagnostic(LATEST_RELEASE_URL, err) }
    }
  })()
  inFlightLatestReleaseTag = load
  void load.finally(() => {
    if (inFlightLatestReleaseTag === load) {
      inFlightLatestReleaseTag = null
    }
  })
  return (await raceWithAbort(load, signal)) ?? { tag: null }
}

export type LatestStableReleaseTagResult = {
  tag: string | null
  /** The latest stable tag, held because it would downgrade the daemon protocol. */
  daemonProtocolHeldTag?: string
  /** The latest stable tag when it is newer than currentVersion but its asset is not ready. */
  notReadyTag?: string
  /** Sanitized failure diagnostic when lookup or manifest probing is unavailable. */
  detail?: string
}

export async function fetchLatestStableReleaseTag(
  currentVersion: string,
  runningDaemonProtocolVersion: number = PROTOCOL_VERSION,
  options: {
    probeTagReadiness?: (tag: string, signal?: AbortSignal) => Promise<PlatformManifestStatus>
    skipDaemonProtocolHold?: boolean
    signal?: AbortSignal
  } = {}
): Promise<LatestStableReleaseTagResult> {
  if (options.signal?.aborted) {
    return { tag: null }
  }
  try {
    const resolved = await resolveLatestStableTagName(options.signal)
    if (!resolved.tag) {
      return { tag: null, ...(resolved.detail ? { detail: resolved.detail } : {}) }
    }
    const { tag } = resolved
    const version = normalizeTagToVersion(tag)
    const manifest = await (options.probeTagReadiness ?? getPlatformManifestStatus)(
      tag,
      options.signal
    )
    if (manifest.readiness !== 'ready') {
      if (manifest.readiness === 'not-ready' && compareVersions(version, currentVersion) > 0) {
        return { tag: null, notReadyTag: tag }
      }
      return {
        tag: null,
        ...(manifest.readiness === 'unavailable' && manifest.detail
          ? { detail: manifest.detail }
          : {})
      }
    }
    return !options.skipDaemonProtocolHold &&
      isHeldForDaemonProtocol(currentVersion, runningDaemonProtocolVersion, version, manifest)
      ? { tag: null, daemonProtocolHeldTag: tag }
      : { tag }
  } catch (err) {
    return { tag: null, detail: describeFetchDiagnostic(LATEST_RELEASE_URL, err) }
  }
}
