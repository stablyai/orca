import { PROTOCOL_VERSION } from '../../daemon/protocol/daemon-protocol-version'
import { normalizeTagToVersion } from '../../../shared/updater/release-channel'
import { isPrereleaseVersion, isValidVersion } from './updater-fallback'
import {
  getPlatformManifestStatus,
  requestReleaseHead,
  type PlatformManifestStatus
} from './updater-release-readiness'
import { isHeldForDaemonProtocol } from './updater-daemon-protocol-hold'
import { loadSharedLatestStableTag } from './updater-release-discovery-cache'

export type LatestStableReleaseTagResult = {
  tag: string | null
  /** The latest stable tag, held because it would downgrade the daemon protocol. */
  daemonProtocolHeldTag?: string
}

async function resolveLatestStableRedirectTag(): Promise<string | null> {
  // Resolve only the release-page redirect; installer redirects continue on to signed storage URLs.
  const latestUrl = 'https://github.com/stablyai/orca/releases/latest'
  const response = await requestReleaseHead(latestUrl)
  if (!response?.redirectUrl || response.statusCode < 300 || response.statusCode >= 400) {
    return null
  }
  const target = new URL(response.redirectUrl, latestUrl)
  const match = target.pathname.match(/^\/stablyai\/orca\/releases\/tag\/([^/]+)$/)
  if (target.origin !== 'https://github.com' || !match) {
    return null
  }
  const tag = decodeURIComponent(match[1])
  const version = normalizeTagToVersion(tag)
  return isValidVersion(version) && !isPrereleaseVersion(version) ? tag : null
}

export async function fetchLatestStableReleaseTag(
  currentVersion: string,
  runningDaemonProtocolVersion: number = PROTOCOL_VERSION,
  options: {
    probeTagReadiness?: (tag: string) => Promise<PlatformManifestStatus>
    skipDaemonProtocolHold?: boolean
  } = {}
): Promise<LatestStableReleaseTagResult> {
  try {
    const tag = await loadSharedLatestStableTag(resolveLatestStableRedirectTag)
    if (!tag) {
      return { tag: null }
    }
    const version = normalizeTagToVersion(tag)
    const manifest = await (options.probeTagReadiness ?? getPlatformManifestStatus)(tag)
    if (manifest.readiness !== 'ready') {
      return { tag: null }
    }
    return !options.skipDaemonProtocolHold &&
      isHeldForDaemonProtocol(currentVersion, runningDaemonProtocolVersion, version, manifest)
      ? { tag: null, daemonProtocolHeldTag: tag }
      : { tag }
  } catch {
    return { tag: null }
  }
}
