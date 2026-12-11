import { WINDOWS_ARM64_UPDATE_CHANNEL } from '../../shared/updater/release-channel'
import { isWindowsArm64 } from '../windows-arm64'
import { getMacArm64ZipMirror } from './mac-arm64-zip-mirror'

type GenericUpdateFeedOptions = {
  provider: 'generic'
  url: string
  channel?: string
  useMultipleRangeRequest: false
  resolveMacZipMirror?: ReturnType<typeof getMacArm64ZipMirror>
}

export function getPinnedReleaseUpdateFeedOptions(url: string): GenericUpdateFeedOptions {
  const options = getGenericUpdateFeedOptions(url)
  const resolveMacZipMirror = getMacArm64ZipMirror(url)
  return resolveMacZipMirror ? { ...options, resolveMacZipMirror } : options
}

/** electron-updater reads `latest.yml` on every Windows arch; native ARM64 must read its own manifest. */
export function getGenericUpdateFeedOptions(url: string): GenericUpdateFeedOptions {
  return {
    provider: 'generic',
    url,
    // GitHub's release CDN rejects multipart ranges with 501, forcing a full download instead of a differential one.
    useMultipleRangeRequest: false,
    ...(isWindowsArm64() && { channel: WINDOWS_ARM64_UPDATE_CHANNEL })
  }
}
