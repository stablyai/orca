import { existsSync, mkdirSync, renameSync, rmSync, statSync } from 'node:fs'
import { writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { getAppEnvironment } from '../../../shared/app-lifecycle/app-environment'
import { cancelUnreadResponseBody } from '../../lib/unread-response-body'
import { mainSessionFetch } from '../../network/main-session-fetch'
import { EmulatorError } from '../emulator-errors'
import { emulatorFailureText } from '../../../shared/emulator/emulator-failure-copy'
import { emulatorProbe, emulatorProbeError } from '../emulator-probe'
import { SCRCPY_SERVER_VERSION } from './scrcpy-server-deploy'

// Cache the version-pinned release asset as .jar; GitHub publishes it without that extension.
const DOWNLOAD_URL = `https://github.com/Genymobile/scrcpy/releases/download/v${SCRCPY_SERVER_VERSION}/scrcpy-server-v${SCRCPY_SERVER_VERSION}`
const MIN_VALID_BYTES = 10_000
const DOWNLOAD_DEADLINE_MS = 60_000
const MAX_REDIRECTS = 5

export function scrcpyServerJarPath(): string {
  return join(
    getAppEnvironment().getPath('userData'),
    'scrcpy',
    `scrcpy-server-v${SCRCPY_SERVER_VERSION}.jar`
  )
}

export function isScrcpyServerJarReady(): boolean {
  try {
    const path = scrcpyServerJarPath()
    return existsSync(path) && statSync(path).size >= MIN_VALID_BYTES
  } catch {
    return false
  }
}

let inFlightDownload: Promise<string> | null = null

export async function ensureScrcpyServerJar(): Promise<string> {
  const path = scrcpyServerJarPath()
  if (isScrcpyServerJarReady()) {
    return path
  }
  if (!inFlightDownload) {
    inFlightDownload = downloadScrcpyServerJar(path).finally(() => {
      inFlightDownload = null
    })
  }
  return inFlightDownload
}

async function downloadScrcpyServerJar(path: string): Promise<string> {
  emulatorProbe('scrcpy.jar.download.start', { url: DOWNLOAD_URL, dest: path })
  mkdirSync(dirname(path), { recursive: true })
  const downloadPath = `${path}.download`
  // One deadline for every hop so redirects cannot multiply it.
  const signal = AbortSignal.timeout(DOWNLOAD_DEADLINE_MS)
  try {
    const bytes = await fetchScrcpyServerBytes(DOWNLOAD_URL, signal)
    if (bytes.byteLength < MIN_VALID_BYTES) {
      throw new EmulatorError('emulator_helper_failed', emulatorFailureText('scrcpyServerInvalid'))
    }
    await writeFile(downloadPath, bytes)
    renameSync(downloadPath, path)
  } catch (error) {
    emulatorProbeError('scrcpy.jar.download.fail', error, { url: DOWNLOAD_URL })
    if (error instanceof EmulatorError) {
      throw error
    }
    const detail = error instanceof Error ? error.message : 'unknown error'
    throw new EmulatorError(
      'emulator_helper_failed',
      emulatorFailureText('scrcpyDownloadFailed', { detail })
    )
  } finally {
    rmSync(downloadPath, { force: true })
  }
  emulatorProbe('scrcpy.jar.download.ok', { dest: path, bytes: statSync(path).size })
  return path
}

/** Follows the release redirects through the app's HTTP stack so Orca's Network Proxy setting, the OS proxy and headless proxy env apply. */
async function fetchScrcpyServerBytes(
  url: string,
  signal: AbortSignal,
  redirects = 0
): Promise<Uint8Array> {
  const response = await mainSessionFetch(url, { redirect: 'manual', signal })
  if (response.status >= 300 && response.status < 400) {
    const location = response.headers.get('location')
    await cancelUnreadResponseBody(response)
    if (!location) {
      throw new Error(`HTTP ${response.status} without a location`)
    }
    // Resolve relative Locations and refuse protocol downgrades (http:).
    const next = new URL(location, url)
    if (next.protocol !== 'https:') {
      throw new Error(`refusing non-https redirect to ${next.protocol}`)
    }
    if (redirects >= MAX_REDIRECTS) {
      throw new Error('too many redirects')
    }
    return fetchScrcpyServerBytes(next.toString(), signal, redirects + 1)
  }
  if (response.status !== 200) {
    await cancelUnreadResponseBody(response)
    throw new Error(`HTTP ${response.status}`)
  }
  return new Uint8Array(await response.arrayBuffer())
}
