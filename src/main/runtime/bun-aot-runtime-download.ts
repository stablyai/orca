import { createHash } from 'node:crypto'
import { createWriteStream } from 'node:fs'
import { access, chmod, mkdir, rename, rm, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import process from 'node:process'
import {
  getReleaseRepoForChannel,
  getVersionChannel,
  MAIN_RELEASE_REPO,
  normalizeTagToVersion
} from '../../shared/updater/release-channel'
import { mainSessionFetch } from '../network/main-session-fetch'

export type BunAotDownloadErrorCode =
  | 'aborted'
  | 'http_error'
  | 'checksum_missing'
  | 'checksum_invalid'
  | 'checksum_mismatch'
  | 'write_error'
  | 'network_error'

export class BunAotDownloadError extends Error {
  readonly code: BunAotDownloadErrorCode
  readonly httpStatus?: number

  constructor(code: BunAotDownloadErrorCode, message: string, httpStatus?: number) {
    super(message)
    this.name = 'BunAotDownloadError'
    this.code = code
    this.httpStatus = httpStatus
  }
}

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

export function bunAotCliEnabledMarkerPath(userDataPath: string, appVersion: string): string {
  return join(userDataPath, 'runtime', 'bun-aot', appVersion, '.cli-enabled')
}

export async function syncBunAotCliMarker(options: {
  userDataPath: string
  appVersion: string
  enabled: boolean
  binaryPresent: boolean
}): Promise<void> {
  const markerPath = bunAotCliEnabledMarkerPath(options.userDataPath, options.appVersion)
  if (options.enabled && options.binaryPresent) {
    await mkdir(dirname(markerPath), { recursive: true }).catch(() => {})
    await writeFile(markerPath, '1\n').catch(() => {})
  } else {
    await rm(markerPath, { force: true }).catch(() => {})
  }
}

/** Runs marker updates for one app version in order, reading the setting when each one runs.
 *  An update queued while the runtime was on cannot restore the marker after opt-out. */
export function createBunAotCliMarkerSync(options: {
  userDataPath: string
  appVersion: string
  isEnabled: () => boolean
}): (knownBinaryPresent?: boolean) => Promise<void> {
  const { userDataPath, appVersion } = options
  let queue: Promise<void> = Promise.resolve()
  return (knownBinaryPresent) => {
    queue = queue.then(async () => {
      const binaryPresent =
        knownBinaryPresent ??
        (await access(bunAotRuntimeInstallPath(userDataPath, appVersion)).then(
          () => true,
          () => false
        ))
      await syncBunAotCliMarker({
        userDataPath,
        appVersion,
        enabled: options.isEnabled(),
        binaryPresent
      })
    })
    return queue
  }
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

function throwIfAborted(signal: AbortSignal): void {
  if (signal.aborted) {
    throw new BunAotDownloadError('aborted', 'Download cancelled.')
  }
}

export async function downloadAndVerifyBunAotBinary(options: {
  url: string
  installPath: string
  signal: AbortSignal
  onProgress: (downloadedBytes: number, totalBytes: number | null) => void
  onVerifying: (downloadedBytes: number, totalBytes: number | null) => void
}): Promise<{ downloadedBytes: number; totalBytes: number }> {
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
    let response: Response
    try {
      response = await mainSessionFetch(url, { signal, redirect: 'follow' })
    } catch (error: unknown) {
      throwIfAborted(signal)
      throw new BunAotDownloadError(
        'network_error',
        error instanceof Error ? error.message : 'Network error downloading runtime.'
      )
    }
    if (!response.ok || !response.body) {
      throw new BunAotDownloadError(
        'http_error',
        response.status === 404
          ? 'Bun AOT runtime binary is not available for this Orca release and platform (HTTP 404). Update to the latest release or continue using the standard runtime.'
          : `HTTP ${String(response.status)} downloading Bun AOT runtime.`,
        response.status
      )
    }
    const contentLength = Number(response.headers.get('content-length') ?? '')
    const totalBytes = Number.isFinite(contentLength) && contentLength > 0 ? contentLength : null
    onProgress(0, totalBytes)

    const hash = createHash('sha256')
    const out = createWriteStream(tmpPath)
    const streamState: { error: Error | null } = { error: null }
    const streamErrorPromise = new Promise<never>((_, reject) => {
      out.once('error', (err) => {
        streamState.error = err
        reject(new BunAotDownloadError('write_error', err.message))
      })
    })
    // Prevent unhandled rejection if the read loop fails before awaiting streamErrorPromise.
    streamErrorPromise.catch(() => {})

    const reader = response.body.getReader()
    let downloadedBytes = 0

    try {
      while (true) {
        const { done, value } = await Promise.race([reader.read(), streamErrorPromise])
        if (done) {
          break
        }
        throwIfAborted(signal)
        if (streamState.error) {
          throw new BunAotDownloadError('write_error', streamState.error.message)
        }
        if (value && value.byteLength > 0) {
          downloadedBytes += value.byteLength
          hash.update(value)
          if (!out.write(value)) {
            await Promise.race([
              new Promise<void>((resolve) => out.once('drain', resolve)),
              streamErrorPromise
            ])
          }
          onProgress(downloadedBytes, totalBytes)
        }
      }
      await Promise.race([
        new Promise<void>((resolve, reject) => {
          out.end((err?: Error | null) =>
            err ? reject(new BunAotDownloadError('write_error', err.message)) : resolve()
          )
        }),
        streamErrorPromise
      ])
    } catch (error: unknown) {
      out.destroy()
      throw error
    }

    throwIfAborted(signal)
    onVerifying(downloadedBytes, totalBytes)
    const expectedSha = await fetchRequiredSha256(`${url}.sha256`, signal)
    const actualSha = hash.digest('hex')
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

async function fetchRequiredSha256(url: string, signal: AbortSignal): Promise<string> {
  throwIfAborted(signal)
  let res: Response
  try {
    res = await mainSessionFetch(url, { signal, redirect: 'follow' })
  } catch (error: unknown) {
    throwIfAborted(signal)
    throw new BunAotDownloadError(
      'checksum_missing',
      error instanceof Error ? `Checksum unavailable: ${error.message}` : 'Checksum unavailable.'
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
}
