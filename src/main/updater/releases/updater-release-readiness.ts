import { net } from 'electron'
import { parse } from 'yaml'
import {
  getUpdateManifestNamesForPlatform,
  WINDOWS_ARM64_UPDATE_CHANNEL
} from '../../../shared/updater/release-channel'
import { REMOTE_SERVER_UPDATE_CAPABILITY } from '../../../shared/remote-runtime/host-catalog/remote-server-update'
import { readManifestDaemonProtocolVersion } from '../../../shared/updater/daemon-protocol-downgrade'
import { isWindowsArm64 } from '../../windows-arm64'
import { raceWithAbort } from './updater-release-delay'

const inFlightAssetHeads = new Map<string, Promise<ReleaseReadiness>>()

const RELEASES_DOWNLOAD_BASE = 'https://github.com/stablyai/orca/releases/download'
export const FETCH_TIMEOUT_MS = 5000

export function getReleaseDownloadUrl(tag: string): string {
  return `${RELEASES_DOWNLOAD_BASE}/${encodeURIComponent(tag)}`
}

function getPlatformManifestName(): string {
  if (process.platform === 'darwin') {
    return 'latest-mac.yml'
  }
  if (process.platform === 'linux') {
    // Match electron-updater getChannelFilePrefix(): non-x64 Linux appends -${arch}.
    return process.arch === 'x64' ? 'latest-linux.yml' : `latest-linux-${process.arch}.yml`
  }
  if (isWindowsArm64()) {
    return `${WINDOWS_ARM64_UPDATE_CHANNEL}.yml`
  }
  return 'latest.yml'
}

function getReleaseManifestUrl(tag: string): string {
  return `${getReleaseDownloadUrl(tag)}/${getPlatformManifestName()}`
}

function getReleaseAssetUrl(tag: string, assetName: string): string {
  return `${getReleaseDownloadUrl(tag)}/${encodeURIComponent(assetName)}`
}

type ManifestAssetEntry = {
  url?: unknown
  path?: unknown
}

function getManifestAssetNames(
  parsed: {
    files?: ManifestAssetEntry[]
    path?: unknown
  } | null
): string[] {
  const names = new Set<string>()
  for (const file of Array.isArray(parsed?.files) ? parsed.files : []) {
    const value = typeof file.url === 'string' ? file.url : file.path
    if (typeof value === 'string' && value.trim()) {
      names.add(value.trim())
    }
  }
  if (typeof parsed?.path === 'string' && parsed.path.trim()) {
    names.add(parsed.path.trim())
  }
  return [...names]
}

type ReleaseReadiness = 'ready' | 'not-ready' | 'unavailable'

export type PlatformManifestStatus = {
  readiness: ReleaseReadiness
  daemonProtocolVersion: number | null
}

type ReleaseHeadResponse = { statusCode: number; redirectUrl?: string }

export function requestReleaseHead(
  assetUrl: string,
  redirect: 'manual' | 'follow' = 'manual',
  signal?: AbortSignal
): Promise<ReleaseHeadResponse | null> {
  if (signal?.aborted) {
    return Promise.resolve(null)
  }
  return new Promise((resolve) => {
    const request = net.request({ method: 'HEAD', url: assetUrl, redirect })
    let settled = false
    const onAbort = (): void => {
      try {
        request.abort()
      } catch {
        // The request may already have been cancelled by Electron.
      }
      settle(null)
    }
    const settle = (response: ReleaseHeadResponse | null): void => {
      if (settled) {
        return
      }
      settled = true
      clearTimeout(timeout)
      signal?.removeEventListener('abort', onAbort)
      resolve(response)
    }
    signal?.addEventListener('abort', onAbort, { once: true })
    const timeout = setTimeout(onAbort, FETCH_TIMEOUT_MS)

    if (redirect === 'manual') {
      request.on('redirect', (statusCode, _method, redirectUrl) => {
        // GitHub's redirect proves existence without fetching the signed storage URL.
        settle({ statusCode, redirectUrl })
      })
    }
    request.on('response', (response) => {
      settle({ statusCode: response.statusCode })
      // Release the unread response: a later loader error (e.g. a proxy 407's tunnel failure) would be unhandled on it.
      request.abort()
    })
    request.on('error', () => settle(null))
    try {
      request.end()
    } catch {
      settle(null)
    }
  })
}

async function getReleaseAssetReadiness(
  tag: string,
  assetName: string,
  forceManualRedirect = false,
  signal?: AbortSignal
): Promise<ReleaseReadiness> {
  if (signal?.aborted) {
    return 'unavailable'
  }
  const key = `${tag}\0${assetName}\0${forceManualRedirect ? 1 : 0}`
  const existing = inFlightAssetHeads.get(key)
  if (existing) {
    return (await raceWithAbort(existing, signal)) ?? 'unavailable'
  }
  const isRelativeAsset = !/^https?:\/\//i.test(assetName)
  const isGitHubReleaseAsset =
    forceManualRedirect ||
    (process.platform === 'win32' &&
      (isRelativeAsset ||
        /^https:\/\/github\.com\/stablyai\/orca\/releases\/download\//i.test(assetName)))
  const assetUrl = isRelativeAsset
    ? getReleaseAssetUrl(tag, assetName.split('/').findLast(Boolean) ?? assetName)
    : assetName
  const load = (async (): Promise<ReleaseReadiness> => {
    // Why: net.fetch HEAD leaves its response without an error listener, so a proxy 407 would crash main.
    const response = await requestReleaseHead(assetUrl, isGitHubReleaseAsset ? 'manual' : 'follow')
    if (!response) {
      return 'unavailable'
    }
    const ready =
      response.redirectUrl !== undefined
        ? response.statusCode >= 300 && response.statusCode < 400
        : response.statusCode >= 200 && response.statusCode < 300
    return response.statusCode === 404 ? 'not-ready' : ready ? 'ready' : 'unavailable'
  })()
  inFlightAssetHeads.set(key, load)
  void load.finally(() => {
    if (inFlightAssetHeads.get(key) === load) {
      inFlightAssetHeads.delete(key)
    }
  })
  return (await raceWithAbort(load, signal)) ?? 'unavailable'
}

export const ORCA_SERVER_SHA256SUMS_ASSET = 'orca-server-sha256sums.txt'

export type RemoteServerReleaseKind = 'app' | 'server'

export function remoteServerReleaseTargetFromStatus(status: {
  hostPlatform?: NodeJS.Platform
  hostArch?: string
  capabilities?: readonly string[]
}): { hostPlatform?: NodeJS.Platform; hostArch?: string; hostKind: RemoteServerReleaseKind } {
  return {
    hostPlatform: status.hostPlatform,
    hostArch: status.hostArch,
    hostKind: status.capabilities?.includes(REMOTE_SERVER_UPDATE_CAPABILITY) ? 'app' : 'server'
  }
}

export function formatRemoteServerPlatform(status: {
  hostPlatform?: NodeJS.Platform
  hostArch?: string
}): string {
  const arch = status.hostArch?.trim()
  return arch ? `${status.hostPlatform ?? 'unknown'}-${arch}` : (status.hostPlatform ?? 'unknown')
}

/** Maps (kind, platform, arch) to release asset names, or null when Orca publishes no build for that target. */
export function getRemoteServerReleaseAssets(
  kind: RemoteServerReleaseKind,
  platform: NodeJS.Platform | undefined,
  arch?: string
): string[] | null {
  if (!platform) {
    return []
  }
  const normalizedArch = arch?.trim() || undefined
  if (kind === 'server') {
    if (platform !== 'linux') {
      return null
    }
    if (!normalizedArch) {
      return [ORCA_SERVER_SHA256SUMS_ASSET]
    }
    return normalizedArch === 'x64' || normalizedArch === 'arm64'
      ? [`orca-server-linux-${normalizedArch}.tar.gz`]
      : null
  }
  if (platform === 'darwin') {
    return !normalizedArch || normalizedArch === 'x64' || normalizedArch === 'arm64'
      ? ['latest-mac.yml']
      : null
  }
  if (platform === 'win32') {
    if (!normalizedArch) {
      return ['latest.yml', `${WINDOWS_ARM64_UPDATE_CHANNEL}.yml`]
    }
    if (normalizedArch === 'x64') {
      return ['latest.yml']
    }
    if (normalizedArch === 'arm64') {
      return [`${WINDOWS_ARM64_UPDATE_CHANNEL}.yml`]
    }
    return null
  }
  if (platform === 'linux') {
    if (!normalizedArch) {
      return [...getUpdateManifestNamesForPlatform('linux')]
    }
    if (normalizedArch === 'x64') {
      return ['latest-linux.yml']
    }
    if (normalizedArch === 'arm64') {
      return ['latest-linux-arm64.yml']
    }
    return null
  }
  return null
}

export async function probeRemoteServerTagReadiness(
  tag: string,
  target: {
    hostPlatform?: NodeJS.Platform
    hostArch?: string
    hostKind?: RemoteServerReleaseKind
  },
  signal?: AbortSignal
): Promise<PlatformManifestStatus> {
  const assetNames = getRemoteServerReleaseAssets(
    target.hostKind ?? 'app',
    target.hostPlatform,
    target.hostArch
  )
  if (assetNames === null) {
    return { readiness: 'not-ready', daemonProtocolVersion: null }
  }
  if (assetNames.length === 0) {
    return { readiness: 'ready', daemonProtocolVersion: null }
  }
  const results = await Promise.all(
    assetNames.map((assetName) => getReleaseAssetReadiness(tag, assetName, true, signal))
  )
  const readiness: ReleaseReadiness = results.includes('ready')
    ? 'ready'
    : results.includes('unavailable')
      ? 'unavailable'
      : 'not-ready'
  return { readiness, daemonProtocolVersion: null }
}

export async function getPlatformManifestStatus(
  tag: string,
  signal?: AbortSignal
): Promise<PlatformManifestStatus> {
  const status = (readiness: ReleaseReadiness, daemonProtocolVersion: number | null = null) => ({
    readiness,
    daemonProtocolVersion
  })
  if (signal?.aborted) {
    return status('unavailable')
  }
  try {
    // Feed entries may precede manifests or installer assets; do not offer downloads that would 404.
    const manifestUrl = getReleaseManifestUrl(tag)
    const fetchSignal = signal
      ? AbortSignal.any([AbortSignal.timeout(FETCH_TIMEOUT_MS), signal])
      : AbortSignal.timeout(FETCH_TIMEOUT_MS)
    const res = await net.fetch(manifestUrl, { signal: fetchSignal })
    if (res.status === 404) {
      return status('not-ready')
    }
    if (!res.ok) {
      return status('unavailable')
    }
    const manifestText = await res.text()
    let manifest: Parameters<typeof getManifestAssetNames>[0]
    let assetNames: string[]
    try {
      manifest = parse(manifestText)
      assetNames = getManifestAssetNames(manifest)
    } catch {
      return status('not-ready')
    }
    if (assetNames.length === 0) {
      return status('not-ready')
    }
    const assetResults = await Promise.all(
      assetNames.map((assetName) => getReleaseAssetReadiness(tag, assetName, false, signal))
    )
    const daemonProtocolVersion = readManifestDaemonProtocolVersion(manifest)
    return assetResults.includes('not-ready')
      ? status('not-ready', daemonProtocolVersion)
      : assetResults.includes('unavailable')
        ? status('unavailable', daemonProtocolVersion)
        : status('ready', daemonProtocolVersion)
  } catch {
    return status('unavailable')
  }
}
