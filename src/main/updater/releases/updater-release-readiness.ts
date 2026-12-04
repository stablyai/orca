import { net } from 'electron'
import { parse } from 'yaml'
import {
  getUpdateManifestNamesForPlatform,
  normalizeTagToVersion,
  WINDOWS_ARM64_UPDATE_CHANNEL
} from '../../../shared/updater/release-channel'
import type {
  RemoteServerUpdateInstallMode,
  RemoteServerUpdateReleaseArtifact
} from '../../../shared/remote-runtime/host-catalog/remote-server-update'
import type { RuntimeDesktopWindowStatus } from '../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import { readManifestDaemonProtocolVersion } from '../../../shared/updater/daemon-protocol-downgrade'
import { PROTOCOL_VERSION } from '../../daemon/protocol/daemon-protocol-version'
import { isWindowsArm64 } from '../../windows-arm64'
import { isHeldForDaemonProtocol } from './updater-daemon-protocol-hold'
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
  invalidManifest?: true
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

export type RemoteServerReadinessTarget = {
  hostPlatform?: NodeJS.Platform
  hostArch?: NodeJS.Architecture
  installMode?: RemoteServerUpdateInstallMode
  releaseArtifact?: RemoteServerUpdateReleaseArtifact
  desktopWindowStatus?: RuntimeDesktopWindowStatus
}

export function isLinuxHeadlessServerTarget(target: RemoteServerReadinessTarget): boolean {
  if (target.hostPlatform !== 'linux') {
    return false
  }
  if (target.releaseArtifact !== undefined) {
    return target.releaseArtifact === 'orcad-server'
  }
  // Older orcad hosts omit releaseArtifact; plain-Node hosts always report desktopWindowStatus='blocked'.
  return (
    target.installMode === 'supervised-headless-serve' && target.desktopWindowStatus === 'blocked'
  )
}

export async function probeRemoteServerTagReadiness(
  tag: string,
  target: RemoteServerReadinessTarget,
  signal?: AbortSignal
): Promise<PlatformManifestStatus> {
  const isHeadless = isLinuxHeadlessServerTarget(target)
  const assetNames = isHeadless
    ? [ORCA_SERVER_SHA256SUMS_ASSET]
    : target.hostPlatform === 'linux' && target.hostArch
      ? [target.hostArch === 'x64' ? 'latest-linux.yml' : `latest-linux-${target.hostArch}.yml`]
      : target.hostPlatform === 'win32' && !target.hostArch
        ? ['latest.yml', `${WINDOWS_ARM64_UPDATE_CHANNEL}.yml`]
        : target.hostPlatform
          ? getUpdateManifestNamesForPlatform(target.hostPlatform, target.hostArch)
          : []
  if (assetNames.length === 0) {
    return { readiness: 'ready', daemonProtocolVersion: null }
  }
  const results = await Promise.all(
    assetNames.map((assetName) => getReleaseAssetReadiness(tag, assetName, true, signal))
  )
  // Without hostArch, Linux hosts may be x64 or arm64; require all platform legs so a half-published release is not pinned onto the wrong arch.
  const requireAll = !isHeadless && target.hostPlatform === 'linux' && !target.hostArch
  const readiness: ReleaseReadiness = requireAll
    ? results.includes('not-ready')
      ? 'not-ready'
      : results.includes('unavailable')
        ? 'unavailable'
        : 'ready'
    : results.includes('ready')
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
  const status = (
    readiness: ReleaseReadiness,
    daemonProtocolVersion: number | null = null,
    invalidManifest?: true
  ): PlatformManifestStatus => ({
    readiness,
    daemonProtocolVersion,
    ...(invalidManifest ? { invalidManifest } : {})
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
      return status('not-ready', null, true)
    }
    if (assetNames.length === 0) {
      return status('not-ready', null, true)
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

export async function resolveFirstReadyManifestTag(
  candidates: readonly string[],
  currentVersion: string,
  isStillActive: () => boolean
): Promise<string | null> {
  const results = await Promise.all(
    candidates.map(async (tag) => ({ tag, manifest: await getPlatformManifestStatus(tag) }))
  )
  if (!isStillActive()) {
    return null
  }
  const ready = results.find(
    ({ tag, manifest }) =>
      manifest.readiness === 'ready' &&
      !isHeldForDaemonProtocol(
        currentVersion,
        PROTOCOL_VERSION,
        normalizeTagToVersion(tag),
        manifest
      )
  )
  return ready?.tag ?? null
}
