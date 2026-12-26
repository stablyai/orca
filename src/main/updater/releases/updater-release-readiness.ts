import { net } from 'electron'
import { parse } from 'yaml'
import {
  getUpdateManifestNamesForPlatform,
  WINDOWS_ARM64_UPDATE_CHANNEL,
  WINDOWS_X64_UPDATE_CHANNEL
} from '../../../shared/updater/release-channel'
import type { RemoteServerUpdateInstallMode } from '../../../shared/remote-runtime/host-catalog/remote-server-update'
import { readManifestDaemonProtocolVersion } from '../../../shared/updater/daemon-protocol-downgrade'
import type { AppUpdateOutcomeReason } from '../../../shared/telemetry/schemas/telemetry-updater-event-schemas'
import { answerProxyLoginOnce } from '../../network/electron-proxy-credentials'
import { getMainHttpClient } from '../../network/http-client'
import { GITHUB_RELEASE_STORAGE_HOSTS } from '../../orcad/updates/orcad-release-source'
import { isWindowsArm64 } from '../../windows-arm64'
import {
  readLinuxPackageType,
  type LinuxPackageType
} from '../linux-package/linux-update-package-type'
import { raceWithAbort } from './updater-release-delay'

type AssetProbeResult = ReleaseReadiness | AppUpdateOutcomeReason
const inFlightAssetHeads = new Map<string, Promise<AssetProbeResult>>()

const RELEASES_DOWNLOAD_BASE = 'https://github.com/stablyai/orca/releases/download'
export const FETCH_TIMEOUT_MS = 5000

export function getReleaseDownloadUrl(tag: string): string {
  return `${RELEASES_DOWNLOAD_BASE}/${encodeURIComponent(tag)}`
}

export function getPlatformManifestName(): string {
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
  return `${WINDOWS_X64_UPDATE_CHANNEL}.yml`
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
  cause?: AppUpdateOutcomeReason
}

type ReleaseHeadResponse = { statusCode: number; redirectUrl?: string; timedOut?: boolean }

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
    const proxySession = getMainHttpClient().proxySession()
    if (proxySession) {
      answerProxyLoginOnce(request, proxySession)
    }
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
    const timeout = setTimeout(() => {
      settle({ statusCode: 0, timedOut: true })
      onAbort()
    }, FETCH_TIMEOUT_MS)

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

const manifestAssetPathname = (s: string): string =>
  (URL.parse(s)?.pathname ?? s).split(/[?#]/, 1)[0]

function filterLinuxManifestAssets(assetNames: string[], pkg: LinuxPackageType): string[] {
  const ext =
    pkg === 'deb' ? '.deb' : pkg === 'rpm' ? '.rpm' : pkg === 'non-root' ? '.appimage' : ''
  const matching = ext
    ? assetNames.filter((n) => manifestAssetPathname(n).toLowerCase().endsWith(ext))
    : []
  return matching.length > 0 ? matching : assetNames
}

function isExpectedGitHubAssetRedirect(redirectUrl: string, assetUrl: string): boolean {
  const t = URL.parse(redirectUrl, assetUrl)
  return Boolean(
    t?.protocol === 'https:' &&
    !t.port &&
    !t.username &&
    !t.password &&
    GITHUB_RELEASE_STORAGE_HOSTS.has(t.hostname)
  )
}

const httpStatusCause = (code: number): AppUpdateOutcomeReason =>
  code === 407 ? 'proxy_auth' : code === 429 ? 'rate_limited' : 'http_status'

async function getReleaseAssetReadiness(
  tag: string,
  assetName: string,
  forceManualRedirect = false,
  signal?: AbortSignal
): Promise<AssetProbeResult> {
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
    isRelativeAsset ||
    /^https:\/\/github\.com\/stablyai\/orca\/releases\/download\//i.test(assetName)
  const pathname = isRelativeAsset ? manifestAssetPathname(assetName) : assetName
  const assetUrl = isRelativeAsset
    ? getReleaseAssetUrl(tag, pathname.split('/').findLast(Boolean) ?? pathname)
    : assetName
  const load = (async (): Promise<AssetProbeResult> => {
    // Why: net.fetch HEAD leaves its response without an error listener, so a proxy 407 would crash main.
    const response = await requestReleaseHead(assetUrl, isGitHubReleaseAsset ? 'manual' : 'follow')
    if (!response || response.timedOut) {
      return response ? 'timeout' : 'network_unreachable'
    }
    if (response.redirectUrl !== undefined) {
      return response.statusCode >= 300 &&
        response.statusCode < 400 &&
        isExpectedGitHubAssetRedirect(response.redirectUrl, assetUrl)
        ? 'ready'
        : 'release_unavailable'
    }
    return response.statusCode === 404
      ? 'not-ready'
      : response.statusCode >= 200 && response.statusCode < 300
        ? 'ready'
        : httpStatusCause(response.statusCode)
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

export function isLinuxHeadlessServerTarget(target: {
  hostPlatform?: NodeJS.Platform
  installMode?: RemoteServerUpdateInstallMode
}): boolean {
  return target.hostPlatform === 'linux' && target.installMode === 'supervised-headless-serve'
}

export async function probeRemoteServerTagReadiness(
  tag: string,
  target: { hostPlatform?: NodeJS.Platform; installMode?: RemoteServerUpdateInstallMode },
  signal?: AbortSignal
): Promise<PlatformManifestStatus> {
  const assetNames = isLinuxHeadlessServerTarget(target)
    ? [ORCA_SERVER_SHA256SUMS_ASSET]
    : target.hostPlatform
      ? getUpdateManifestNamesForPlatform(target.hostPlatform)
      : []
  if (assetNames.length === 0) {
    return { readiness: 'ready', daemonProtocolVersion: null }
  }
  const results = await Promise.all(
    assetNames.map((assetName) => getReleaseAssetReadiness(tag, assetName, true, signal))
  )
  const readiness: ReleaseReadiness = results.includes('ready')
    ? 'ready'
    : results.every((r) => r === 'not-ready')
      ? 'not-ready'
      : 'unavailable'
  return { readiness, daemonProtocolVersion: null }
}

export async function getPlatformManifestStatus(
  tag: string,
  signal?: AbortSignal
): Promise<PlatformManifestStatus> {
  const status = (
    readiness: ReleaseReadiness,
    daemonProtocolVersion: number | null = null,
    cause?: AppUpdateOutcomeReason
  ): PlatformManifestStatus => ({
    readiness,
    daemonProtocolVersion,
    ...(cause ? { cause } : {})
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
    const res = await getMainHttpClient().fetch(manifestUrl, { signal: fetchSignal })
    if (res.status === 404) {
      return status('not-ready')
    }
    if (!res.ok) {
      return status('unavailable', null, httpStatusCause(res.status))
    }
    const manifestText = await res.text()
    let manifest: Parameters<typeof getManifestAssetNames>[0] = null
    let assetNames: string[]
    try {
      manifest = parse(manifestText, { maxAliasCount: 0, logLevel: 'silent' })
      assetNames = getManifestAssetNames(manifest)
    } catch {
      return status('not-ready', null, 'manifest_invalid')
    }
    if (assetNames.length === 0) {
      return status('not-ready', null, 'manifest_invalid')
    }
    if (process.platform === 'linux') {
      const pkg = await raceWithAbort(readLinuxPackageType(), signal)
      if (pkg === null || signal?.aborted) {
        return status('unavailable')
      }
      assetNames = filterLinuxManifestAssets(assetNames, pkg)
    }
    const assetResults = await Promise.all(
      assetNames.map((assetName) => getReleaseAssetReadiness(tag, assetName, false, signal))
    )
    const daemonProtocolVersion = readManifestDaemonProtocolVersion(manifest)
    const failed = assetResults.find((r) => r !== 'ready' && r !== 'not-ready')
    return assetResults.includes('not-ready')
      ? status('not-ready', daemonProtocolVersion)
      : failed
        ? status(
            'unavailable',
            daemonProtocolVersion,
            failed === 'unavailable' ? undefined : failed
          )
        : status('ready', daemonProtocolVersion)
  } catch (err) {
    const timedOut =
      err instanceof Error &&
      (err.name === 'TimeoutError' || ('code' in err && err.code === 'ETIMEDOUT'))
    return status(
      'unavailable',
      null,
      signal?.aborted ? undefined : timedOut ? 'timeout' : 'network_unreachable'
    )
  }
}
