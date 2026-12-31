import { parse } from 'yaml'
import {
  getUpdateManifestNamesForPlatform,
  WINDOWS_ARM64_UPDATE_CHANNEL,
  WINDOWS_X64_UPDATE_CHANNEL
} from '#shared/updater/release-channel'
import type {
  RemoteServerUpdateDistribution,
  RemoteServerUpdateInstallMode
} from '#shared/remote-runtime/host-catalog/remote-server-update'
import { readManifestDaemonProtocolVersion } from '#shared/updater/daemon-protocol-downgrade'
import { answerProxyLoginOnce } from '../../network/electron-proxy-credentials'
import { getMainHttpClient } from '../../network/http-client'
import { GITHUB_RELEASE_STORAGE_HOSTS } from './github-release-storage-hosts'
import { isWindowsArm64 } from '../../windows-arm64'
import {
  readLinuxPackageType,
  type LinuxPackageType
} from '../linux-package/linux-update-package-type'
import { raceWithAbort } from './updater-release-delay'

const inFlightAssetHeads = new Map<string, Promise<ReleaseReadiness>>()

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
  const client = getMainHttpClient()
  const requestHead = client.request
  if (!requestHead) {
    const timeout = AbortSignal.timeout(FETCH_TIMEOUT_MS)
    return client
      .fetch(assetUrl, {
        method: 'HEAD',
        redirect,
        signal: signal ? AbortSignal.any([signal, timeout]) : timeout
      })
      .then(
        (response) => ({
          statusCode: response.status,
          redirectUrl:
            redirect === 'manual' && [301, 302, 303, 307, 308].includes(response.status)
              ? (response.headers.get('location') ?? undefined)
              : undefined
        }),
        () => null
      )
  }
  return new Promise((resolve) => {
    const request = requestHead({ method: 'HEAD', url: assetUrl, redirect })
    const proxySession = client.proxySession()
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
    isRelativeAsset ||
    /^https:\/\/github\.com\/stablyai\/orca\/releases\/download\//i.test(assetName)
  const pathname = isRelativeAsset ? manifestAssetPathname(assetName) : assetName
  const assetUrl = isRelativeAsset
    ? getReleaseAssetUrl(tag, pathname.split('/').findLast(Boolean) ?? pathname)
    : assetName
  const load = (async (): Promise<ReleaseReadiness> => {
    // Why: net.fetch HEAD leaves its response without an error listener, so a proxy 407 would crash main.
    const response = await requestReleaseHead(assetUrl, isGitHubReleaseAsset ? 'manual' : 'follow')
    if (!response) {
      return 'unavailable'
    }
    const ready =
      response.redirectUrl !== undefined
        ? response.statusCode >= 300 &&
          response.statusCode < 400 &&
          isExpectedGitHubAssetRedirect(response.redirectUrl, assetUrl)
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

const SUPPORTED_DISTRIBUTION_ARCHES = new Set(['x64', 'arm64'])

export type RemoteServerReleaseTarget = {
  hostPlatform?: NodeJS.Platform
  installMode?: RemoteServerUpdateInstallMode
  distribution?: RemoteServerUpdateDistribution
}

function parseDistribution(
  distribution: RemoteServerUpdateDistribution | undefined
): RemoteServerUpdateDistribution | 'unknown-kind' | null {
  if (!distribution || typeof distribution !== 'object') {
    return null
  }
  const kind: unknown = distribution.kind
  const arch: unknown = distribution.arch
  if (typeof kind !== 'string' || typeof arch !== 'string') {
    return null
  }
  return kind === 'app' || kind === 'server' ? { kind, arch: arch.trim() } : 'unknown-kind'
}

function getExplicitDistributionProbeAssets(
  hostPlatform: NodeJS.Platform | undefined,
  distribution: RemoteServerUpdateDistribution
): readonly string[] | null {
  if (!SUPPORTED_DISTRIBUTION_ARCHES.has(distribution.arch)) {
    return null
  }
  if (distribution.kind === 'server') {
    return hostPlatform === 'linux' ? [ORCA_SERVER_SHA256SUMS_ASSET] : null
  }
  if (hostPlatform === 'darwin') {
    return ['latest-mac.yml']
  }
  if (hostPlatform === 'win32') {
    return [
      `${distribution.arch === 'arm64' ? WINDOWS_ARM64_UPDATE_CHANNEL : WINDOWS_X64_UPDATE_CHANNEL}.yml`
    ]
  }
  return hostPlatform === 'linux'
    ? [distribution.arch === 'arm64' ? 'latest-linux-arm64.yml' : 'latest-linux.yml']
    : null
}

export function getRemoteServerRequiredAsset(
  target: RemoteServerReleaseTarget
): string | undefined {
  const assets = getRemoteServerProbeAssets(target)
  if (!assets || assets.length !== 1) {
    return undefined
  }
  return parseDistribution(target.distribution) || assets[0] === ORCA_SERVER_SHA256SUMS_ASSET
    ? assets[0]
    : undefined
}

export function getRemoteServerProbeAssets(
  target: RemoteServerReleaseTarget
): readonly string[] | null {
  const parsed = parseDistribution(target.distribution)
  if (parsed) {
    return parsed === 'unknown-kind'
      ? null
      : getExplicitDistributionProbeAssets(target.hostPlatform, parsed)
  }
  return target.hostPlatform === 'linux' && target.installMode === 'supervised-headless-serve'
    ? [ORCA_SERVER_SHA256SUMS_ASSET]
    : target.hostPlatform
      ? getUpdateManifestNamesForPlatform(target.hostPlatform)
      : []
}

export async function probeRemoteServerTagReadiness(
  tag: string,
  target: RemoteServerReleaseTarget,
  signal?: AbortSignal
): Promise<PlatformManifestStatus> {
  const assetNames = getRemoteServerProbeAssets(target)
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
    const res = await getMainHttpClient().fetch(manifestUrl, { signal: fetchSignal })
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
      manifest = parse(manifestText, { maxAliasCount: 0, logLevel: 'silent' })
      assetNames = getManifestAssetNames(manifest)
    } catch {
      return status('not-ready')
    }
    if (assetNames.length === 0) {
      return status('not-ready')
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
    return assetResults.includes('not-ready')
      ? status('not-ready', daemonProtocolVersion)
      : assetResults.includes('unavailable')
        ? status('unavailable', daemonProtocolVersion)
        : status('ready', daemonProtocolVersion)
  } catch {
    return status('unavailable')
  }
}
