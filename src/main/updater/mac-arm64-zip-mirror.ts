import type { ResolvedUpdateFileInfo } from 'electron-updater'

const PINNED_RELEASE_FEED =
  /^https:\/\/github\.com\/stablyai\/orca\/releases\/download\/v?(\d+\.\d+\.\d+(?:-[0-9A-Za-z]+(?:[.-][0-9A-Za-z]+)*)?)\/?$/
const HTTPS_ORIGIN = /^https:\/\/(?:[A-Za-z0-9.-]+|\[[0-9A-Fa-f:.]+\])(?::\d+)?\/?$/

function originFromConfig(value: string | undefined): string | undefined {
  if (!value || /\s/.test(value) || !HTTPS_ORIGIN.test(value)) {
    return undefined
  }
  try {
    return new URL(value).origin
  } catch {
    return undefined
  }
}

export function getMacArm64ZipMirror(
  feedUrl: string,
  configuredOrigin = process.env.ORCA_MAC_ARM64_ZIP_MIRROR,
  platform = process.platform
): ((file: ResolvedUpdateFileInfo, version: string) => URL | undefined) | undefined {
  if (platform !== 'darwin') {
    return undefined
  }
  const versionFromTag = PINNED_RELEASE_FEED.exec(feedUrl)?.[1]
  const mirrorOrigin = originFromConfig(configuredOrigin)
  if (!versionFromTag || !mirrorOrigin || mirrorOrigin === 'https://github.com') {
    return undefined
  }
  const filename = `Orca-${versionFromTag}-arm64-mac.zip`
  const officialZipUrl = `${feedUrl.replace(/\/$/, '')}/${filename}`

  return (file, version) => {
    if (
      version !== versionFromTag ||
      file.url.href !== officialZipUrl ||
      file.info.url !== filename ||
      !Number.isSafeInteger(file.info.size) ||
      Number(file.info.size) <= 0 ||
      typeof file.info.sha512 !== 'string' ||
      !/^(?:[A-Za-z0-9+/]{86}==|[0-9a-f]{128})$/.test(file.info.sha512)
    ) {
      return undefined
    }
    return new URL(file.url.pathname, mirrorOrigin)
  }
}
