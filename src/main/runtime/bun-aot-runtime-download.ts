import { access, chmod, constants as fsConstants, mkdir, rename, rm, stat } from 'node:fs/promises'
import { dirname, isAbsolute, join } from 'node:path'
import process from 'node:process'
import type { BunAotStagedHelper } from '../../shared/runtime/bun-aot-rollout-policy'
import { bunAotSqliteLibraryPath } from '../../shared/runtime/bun-aot-sqlite-library'
import {
  getReleaseRepoForChannel,
  getVersionChannel,
  MAIN_RELEASE_REPO,
  normalizeTagToVersion
} from '../../shared/updater/release-channel'
import {
  bunAotCliEnabledMarkerPath,
  createBunAotCliMarkerSync as createCliMarkerSync,
  revokeAllBunAotCliMarkers,
  syncBunAotCliMarker,
  type BunAotCliRevokeScope
} from './bun-aot-runtime-cli-marker'
import { mainSessionFetch } from '../network/main-session-fetch'
import {
  BunAotDownloadError,
  DEFAULT_READ_IDLE_TIMEOUT_MS,
  isRetriableHttpStatus,
  RETRY_BACKOFF_MS,
  streamBinaryWithRetries,
  throwIfAborted,
  waitForRetryDelay,
  type BunAotDownloadErrorCode
} from './bun-aot-runtime-stream'

export { BunAotDownloadError, type BunAotDownloadErrorCode }

export function sanitizeBunAotTelemetryErrorCode(error: unknown): string {
  if (error instanceof BunAotDownloadError) {
    if (error.code === 'http_error' && error.httpStatus !== undefined) {
      return `http_${String(error.httpStatus)}`
    }
    if (error.code === 'checksum_missing' && error.httpStatus !== undefined) {
      return `checksum_http_${String(error.httpStatus)}`
    }
    return error.code
  }
  return 'unknown'
}

export type SupportedBunAotPlatform = 'darwin' | 'linux' | 'win32'
export type SupportedBunAotArch = 'arm64' | 'x64'

export function resolveBunAotTarget(
  platform: NodeJS.Platform = process.platform,
  arch: string = process.arch
): { platform: SupportedBunAotPlatform; arch: SupportedBunAotArch } | null {
  if (platform !== 'darwin' && platform !== 'linux' && platform !== 'win32') {
    return null
  }
  if (arch !== 'arm64' && arch !== 'x64') {
    return null
  }
  return { platform, arch }
}

export function bunAotRuntimeInstallPath(
  userDataPath: string,
  appVersion: string,
  platform: NodeJS.Platform = process.platform
): string {
  const exeSuffix = platform === 'win32' ? '.exe' : ''
  return join(userDataPath, 'runtime', 'bun-aot', appVersion, `orca-runtime${exeSuffix}`)
}

/** Bundled binary staged inside packaged app resources (`resources/runtime/bun-aot/orca-runtime[.exe]`). */
export function bunAotRuntimeBundledPath(
  resourcesPath: string | undefined,
  platform: NodeJS.Platform = process.platform
): string | null {
  if (!resourcesPath || !isAbsolute(resourcesPath)) {
    return null
  }
  const exeSuffix = platform === 'win32' ? '.exe' : ''
  return join(resourcesPath, 'runtime', 'bun-aot', `orca-runtime${exeSuffix}`)
}

export function bunAotDisabledAfterFailureMarkerPath(
  userDataPath: string,
  appVersion: string,
  stagedHelper?: BunAotStagedHelper
): string {
  // Stored outside `runtime/bun-aot/<version>` so pruning superseded binaries preserves rollback protection.
  const name = stagedHelper ? `${appVersion}.${stagedHelper}` : appVersion
  return join(userDataPath, 'runtime', 'bun-aot-failures', `${name}.marker`)
}

export async function isUsableBunAotBinary(
  filePath: string,
  platform: NodeJS.Platform = process.platform
): Promise<boolean> {
  try {
    const info = await stat(filePath)
    if (!info.isFile()) {
      return false
    }
    if (platform !== 'win32') {
      await access(filePath, fsConstants.X_OK)
    }
    if (platform === 'darwin') {
      await access(bunAotSqliteLibraryPath(filePath))
    }
    return true
  } catch {
    return false
  }
}

export async function isUsableBundledBunAotBinary(
  resourcesPath: string | undefined,
  platform: NodeJS.Platform = process.platform
): Promise<boolean> {
  const bundledPath = bunAotRuntimeBundledPath(resourcesPath, platform)
  return bundledPath !== null && isUsableBunAotBinary(bundledPath, platform)
}

export async function resolveAvailableBunAotBinary(options: {
  userDataPath: string
  appVersion: string
  resourcesPath?: string
  platform?: NodeJS.Platform
}): Promise<{ path: string; bundled: boolean } | null> {
  const platform = options.platform ?? process.platform
  const bundledPath = bunAotRuntimeBundledPath(options.resourcesPath, platform)
  if (bundledPath && (await isUsableBunAotBinary(bundledPath, platform))) {
    return { path: bundledPath, bundled: true }
  }
  const installPath = bunAotRuntimeInstallPath(options.userDataPath, options.appVersion, platform)
  return (await isUsableBunAotBinary(installPath, platform))
    ? { path: installPath, bundled: false }
    : null
}

export {
  bunAotCliEnabledMarkerPath,
  revokeAllBunAotCliMarkers,
  syncBunAotCliMarker,
  type BunAotCliRevokeScope
}

export function createBunAotCliMarkerSync(options: {
  userDataPath: string
  appVersion: string
  resourcesPath?: string
  isEnabled: () => boolean
  getRevokeScope?: () => BunAotCliRevokeScope
}): (knownBinaryPresent?: boolean) => Promise<void> {
  const { userDataPath, appVersion, resourcesPath } = options
  return createCliMarkerSync({
    ...options,
    hasBinary: async () =>
      (await resolveAvailableBunAotBinary({ userDataPath, appVersion, resourcesPath })) !== null
  })
}

export function bunAotRuntimeDownloadUrl(
  appVersion: string,
  platform: SupportedBunAotPlatform,
  arch: SupportedBunAotArch
): string {
  const override = process.env.ORCA_BUN_AOT_RUNTIME_URL?.trim()
  if (override) {
    return override
  }
  const channel = getVersionChannel(appVersion)
  const repo = channel ? getReleaseRepoForChannel(channel) : MAIN_RELEASE_REPO
  const normalizedVersion = normalizeTagToVersion(appVersion)
  const exeSuffix = platform === 'win32' ? '.exe' : ''
  return `https://github.com/${repo}/releases/download/v${normalizedVersion}/orca-runtime-${platform}-${arch}${exeSuffix}`
}

type BunAotFileDownload = {
  url: string
  installPath: string
  signal: AbortSignal
  onProgress: (downloadedBytes: number, totalBytes: number | null) => void
  onVerifying: (downloadedBytes: number, totalBytes: number | null) => void
  readIdleTimeoutMs?: number
  retryDelayMs?: number
}

export async function downloadAndVerifyBunAotBinary(
  options: BunAotFileDownload & { platform: SupportedBunAotPlatform }
): Promise<{ downloadedBytes: number; totalBytes: number }> {
  if (options.platform === 'darwin') {
    // First, so an installed binary always has its library.
    await downloadAndVerifyFile({
      ...options,
      url: bunAotSqliteLibraryPath(options.url),
      installPath: bunAotSqliteLibraryPath(options.installPath),
      onProgress: () => options.onProgress(0, null),
      onVerifying: () => {}
    })
  }
  return downloadAndVerifyFile(options)
}

async function downloadAndVerifyFile(
  options: BunAotFileDownload
): Promise<{ downloadedBytes: number; totalBytes: number }> {
  const { url, installPath, signal, onProgress, onVerifying } = options
  const tmpPath = `${installPath}.download.tmp`

  throwIfAborted(signal)
  try {
    await mkdir(dirname(installPath), { recursive: true })
    await rm(tmpPath, { force: true })
  } catch (error: unknown) {
    throw new BunAotDownloadError(
      'write_error',
      error instanceof Error ? error.message : 'Failed to prepare runtime directory.'
    )
  }

  try {
    const { downloadedBytes, totalBytes, actualSha } = await streamBinaryWithRetries({
      url,
      tmpPath,
      signal,
      readIdleTimeoutMs: options.readIdleTimeoutMs ?? DEFAULT_READ_IDLE_TIMEOUT_MS,
      retryDelayMs: options.retryDelayMs,
      onProgress
    })

    throwIfAborted(signal)
    onVerifying(downloadedBytes, totalBytes)
    const expectedSha = await fetchRequiredSha256(`${url}.sha256`, signal, options.retryDelayMs)
    if (expectedSha !== actualSha) {
      throw new BunAotDownloadError(
        'checksum_mismatch',
        `Checksum mismatch (expected ${expectedSha.slice(0, 12)}, got ${actualSha.slice(0, 12)})`
      )
    }

    throwIfAborted(signal)
    try {
      if (process.platform !== 'win32') {
        await chmod(tmpPath, 0o755)
      }
      throwIfAborted(signal)
      await rename(tmpPath, installPath)
      if (process.platform !== 'win32') {
        try {
          await access(installPath, fsConstants.X_OK)
        } catch {
          await rm(installPath, { force: true }).catch(() => {})
          throw new BunAotDownloadError(
            'noexec_filesystem',
            'Installed runtime is not executable (userData filesystem may be mounted noexec).'
          )
        }
      }
    } catch (error: unknown) {
      if (error instanceof BunAotDownloadError) {
        throw error
      }
      throw new BunAotDownloadError(
        'write_error',
        error instanceof Error ? error.message : 'Failed to install runtime binary.'
      )
    }

    return { downloadedBytes, totalBytes: totalBytes ?? downloadedBytes }
  } catch (error) {
    await rm(tmpPath, { force: true }).catch(() => {})
    throw error
  }
}

async function fetchRequiredSha256(
  url: string,
  signal: AbortSignal,
  retryDelayMs?: number
): Promise<string> {
  for (let attempt = 0; attempt < 2; attempt += 1) {
    throwIfAborted(signal)
    try {
      let res: Response
      try {
        res = await mainSessionFetch(url, { signal, redirect: 'follow' })
      } catch (error: unknown) {
        throwIfAborted(signal)
        throw new BunAotDownloadError(
          'checksum_missing',
          error instanceof Error
            ? `Checksum unavailable: ${error.message}`
            : 'Checksum unavailable.'
        )
      }
      throwIfAborted(signal)
      if (!res.ok) {
        throw new BunAotDownloadError(
          'checksum_missing',
          `Checksum unavailable (HTTP ${String(res.status)}).`,
          res.status
        )
      }
      const text = (await res.text()).trim()
      throwIfAborted(signal)
      const match = /^([a-fA-F0-9]{64})(?:\s|$)/.exec(text)
      if (!match) {
        throw new BunAotDownloadError('checksum_invalid', 'Invalid SHA-256 checksum format.')
      }
      return match[1].toLowerCase()
    } catch (error: unknown) {
      const retriable =
        attempt === 0 &&
        error instanceof BunAotDownloadError &&
        error.code === 'checksum_missing' &&
        isRetriableHttpStatus(error.httpStatus)
      if (!retriable) {
        throw error
      }
      await waitForRetryDelay(retryDelayMs ?? RETRY_BACKOFF_MS[0], signal)
    }
  }
  throw new BunAotDownloadError('checksum_missing', 'Checksum unavailable.')
}
