import {
  hasDedicatedReleaseRepo,
  LEGACY_WINDOWS_ARM64_UPDATE_CHANNEL,
  WINDOWS_ARM64_UPDATE_CHANNEL,
  WINDOWS_X64_UPDATE_CHANNEL,
  type ReleaseChannel
} from '../../shared/updater/release-channel'
import { isWindowsArm64 } from '../windows-arm64'

type GenericUpdateFeedOptions = {
  provider: 'generic'
  url: string
  channel?: string
  useMultipleRangeRequest: false
}

export type GenericUpdateFeedConfigOptions = {
  /** Dev channels (hourly/adhoc) live in dedicated unsigned repos that publish `latest.yml`. */
  releaseChannel?: ReleaseChannel
  /** Explicit pinned downgrade to a pre-bridge Windows tag whose release predates `stable*.yml`. */
  useLegacyWindowsChannel?: boolean
  platform?: NodeJS.Platform
  arch?: string
}

/** Bridge Windows builds read `stable.yml` / `stable-arm64.yml` on main-repo channels so `latest*.yml` can later freeze at the bridge release. */
export function getGenericUpdateFeedOptions(
  url: string,
  options?: GenericUpdateFeedConfigOptions
): GenericUpdateFeedOptions {
  const platform = options?.platform ?? process.platform
  const arch = options?.arch ?? process.arch
  const isDedicatedDevRepo =
    options?.releaseChannel !== undefined && hasDedicatedReleaseRepo(options.releaseChannel)
  let channel: string | undefined
  if (platform === 'win32' && !isDedicatedDevRepo) {
    if (options?.useLegacyWindowsChannel) {
      channel = isWindowsArm64(platform, arch) ? LEGACY_WINDOWS_ARM64_UPDATE_CHANNEL : undefined
    } else {
      channel = isWindowsArm64(platform, arch)
        ? WINDOWS_ARM64_UPDATE_CHANNEL
        : WINDOWS_X64_UPDATE_CHANNEL
    }
  }
  return {
    provider: 'generic',
    url,
    // GitHub's release CDN rejects multipart ranges with 501, forcing a full download instead of a differential one.
    useMultipleRangeRequest: false,
    ...(channel ? { channel } : {})
  }
}
