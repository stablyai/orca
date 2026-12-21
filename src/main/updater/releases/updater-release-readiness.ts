import { net } from 'electron'
import { parse } from 'yaml'
import {
  getUpdateManifestNamesForPlatform,
  WINDOWS_ARM64_UPDATE_CHANNEL,
  WINDOWS_X64_UPDATE_CHANNEL
} from '../../../shared/updater/release-channel'
import type { RemoteServerUpdateInstallMode } from '../../../shared/remote-runtime/host-catalog/remote-server-update'
import { readManifestDaemonProtocolVersion } from '../../../shared/updater/daemon-protocol-downgrade'
import { answerProxyLoginOnce } from '../../network/electron-proxy-credentials'
import { getMainHttpClient } from '../../network/http-client'
import { isWindowsArm64 } from '../../windows-arm64'
import { raceWithAbort } from './updater-release-delay'
import {
  describeFetchDiagnostic,
  sanitizeUrlForDiagnostic
} from '../lifecycle/updater-check-diagnostic'

type AssetReadinessResult = { readiness: ReleaseReadiness; detail?: string }
const inFlightAssetHeads = new Map<string, Promise<AssetReadinessResult>>()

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
  detail?: string
}

type ReleaseHeadResponse = { statusCode: number; redirectUrl?: string }

export function requestReleaseHead(
  assetUrl: string,
  redirect: 'manual' | 'follow' = 'manual',
  signal?: AbortSignal,
  onError?: (detail: string) => void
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
    const onAbort = (timedOut = false): void => {
      if (timedOut && !settled) {
        onError?.(describeFetchDiagnostic(assetUrl, undefined, `${FETCH_TIMEOUT_MS / 1000}s`))
      }
      try {
        request.abort()
      } catch {
        // The request may already have been cancelled by Electron.
      }
      settle(null)
    }
    const onSignalAbort = (): void => onAbort(false)
    const settle = (response: ReleaseHeadResponse | null): void => {
      if (settled) {
        return
      }
      settled = true
      clearTimeout(timeout)
      signal?.removeEventListener('abort', onSignalAbort)
      resolve(response)
    }
    signal?.addEventListener('abort', onSignalAbort, { once: true })
    const timeout = setTimeout(() => onAbort(true), FETCH_TIMEOUT_MS)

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
    request.on('error', (err) => {
      if (!settled) {
        onError?.(describeFetchDiagnostic(assetUrl, err))
      }
      settle(null)
    })
    try {
      request.end()
    } catch (err) {
      if (!settled) {
        onError?.(describeFetchDiagnostic(assetUrl, err))
      }
      settle(null)
    }
  })
}

async function getReleaseAssetReadiness(
  tag: string,
  assetName: string,
  forceManualRedirect = false,
  signal?: AbortSignal
): Promise<AssetReadinessResult> {
  if (signal?.aborted) {
    return { readiness: 'unavailable' }
  }
  const key = `${tag}\0${assetName}\0${forceManualRedirect ? 1 : 0}`
  const existing = inFlightAssetHeads.get(key)
  if (existing) {
    return (await raceWithAbort(existing, signal)) ?? { readiness: 'unavailable' }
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
  const load = (async (): Promise<AssetReadinessResult> => {
    let headError: string | undefined
    // Why: net.fetch HEAD leaves its response without an error listener, so a proxy 407 would crash main.
    const response = await requestReleaseHead(
      assetUrl,
      isGitHubReleaseAsset ? 'manual' : 'follow',
      undefined,
      (detail) => {
        headError = detail
      }
    )
    if (!response) {
      return { readiness: 'unavailable', ...(headError ? { detail: headError } : {}) }
    }
    const ready =
      response.redirectUrl !== undefined
        ? response.statusCode >= 300 && response.statusCode < 400
        : response.statusCode >= 200 && response.statusCode < 300
    if (response.statusCode === 404) {
      return { readiness: 'not-ready' }
    }
    if (ready) {
      return { readiness: 'ready' }
    }
    return {
      readiness: 'unavailable',
      detail: `HTTP ${response.statusCode} fetching ${sanitizeUrlForDiagnostic(assetUrl)}`
    }
  })()
  inFlightAssetHeads.set(key, load)
  void load.finally(() => {
    if (inFlightAssetHeads.get(key) === load) {
      inFlightAssetHeads.delete(key)
    }
  })
  return (await raceWithAbort(load, signal)) ?? { readiness: 'unavailable' }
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
  const unavailable = results.find((result) => result.readiness === 'unavailable')
  const readiness: ReleaseReadiness = results.some((result) => result.readiness === 'ready')
    ? 'ready'
    : unavailable
      ? 'unavailable'
      : 'not-ready'
  return {
    readiness,
    daemonProtocolVersion: null,
    ...(readiness === 'unavailable' && unavailable?.detail ? { detail: unavailable.detail } : {})
  }
}

export async function getPlatformManifestStatus(
  tag: string,
  signal?: AbortSignal
): Promise<PlatformManifestStatus> {
  const status = (
    readiness: ReleaseReadiness,
    daemonProtocolVersion: number | null = null,
    detail?: string
  ): PlatformManifestStatus => ({
    readiness,
    daemonProtocolVersion,
    ...(readiness === 'unavailable' && detail ? { detail } : {})
  })
  if (signal?.aborted) {
    return status('unavailable')
  }
  const manifestUrl = getReleaseManifestUrl(tag)
  try {
    // Feed entries may precede manifests or installer assets; do not offer downloads that would 404.
    const fetchSignal = signal
      ? AbortSignal.any([AbortSignal.timeout(FETCH_TIMEOUT_MS), signal])
      : AbortSignal.timeout(FETCH_TIMEOUT_MS)
    const res = await getMainHttpClient().fetch(manifestUrl, { signal: fetchSignal })
    if (res.status === 404) {
      return status('not-ready')
    }
    if (!res.ok) {
      return status(
        'unavailable',
        null,
        `HTTP ${res.status} fetching ${sanitizeUrlForDiagnostic(manifestUrl)}`
      )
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
    const assetResults = await Promise.all(
      assetNames.map((assetName) => getReleaseAssetReadiness(tag, assetName, false, signal))
    )
    const daemonProtocolVersion = readManifestDaemonProtocolVersion(manifest)
    const unavailableAsset = assetResults.find((result) => result.readiness === 'unavailable')
    return assetResults.some((result) => result.readiness === 'not-ready')
      ? status('not-ready', daemonProtocolVersion)
      : unavailableAsset
        ? status('unavailable', daemonProtocolVersion, unavailableAsset.detail)
        : status('ready', daemonProtocolVersion)
  } catch (err) {
    if (signal?.aborted) {
      return status('unavailable')
    }
    const detail =
      err instanceof Error && err.name === 'TimeoutError'
        ? describeFetchDiagnostic(manifestUrl, err, `${FETCH_TIMEOUT_MS / 1000}s`)
        : describeFetchDiagnostic(manifestUrl, err)
    return status('unavailable', null, detail)
  }
}
