import { createHash, randomUUID } from 'node:crypto'
import { createWriteStream } from 'node:fs'
import { mkdir, readdir, readFile, rm, stat } from 'node:fs/promises'
import { join } from 'node:path'
import type { Writable } from 'node:stream'
import { runProcess } from '@orca/process-host'
import {
  ORCAD_NODE_RUNTIME_DIR_PREFIX,
  ORCAD_NODE_RUNTIME_MARKER_FILENAME,
  ORCAD_NODE_RUNTIME_POSIX_EXECUTABLE,
  ORCAD_RUNTIMES_DIRNAME,
  ORCAD_VERSION_FILENAME
} from '../../../shared/remote-runtime/orcad-distribution/orcad-artifacts'
import {
  ORCAD_REMOTE_DIRNAME,
  ORCAD_UPDATE_RELEASE_BASE_URL_TEST_ENV,
  parseOrcadServerTarballVersionFile
} from '../../../shared/remote-runtime/serve-supervisor/orcad-supervised-update-handoff'
import {
  fetchWithVerifiedRedirects,
  resolveOrcadReleaseBaseUrl,
  type OrcadReleaseTarget
} from './orcad-release-source'
import {
  cleanupStaleOrcadStagingDirs,
  ORCAD_STAGING_DIR_PREFIX
} from './orcad-remote-updater-eligibility'

export { cleanupStaleOrcadStagingDirs }

const MAX_TARBALL_BYTES = 512 * 1024 * 1024
const TAR_TIMEOUT_MS = 120_000
const DOWNLOAD_STALL_TIMEOUT_MS = 60_000
const SHA256_PATTERN = /^[a-f0-9]{64}$/
const FULL_VERSION_PATTERN = /^\d+\.\d+\.\d+\+[a-f0-9]{12}$/

export type ExtractedOrcadRelease = {
  stagingDir: string
  topDir: string
  orcadDir: string
  appVersion: string
  fullVersion: string
  nodeVersion: string
  nodeSha256: string
  bundledNodeExecutablePath: string
}

async function verifyTarArchiveSafety(archivePath: string): Promise<void> {
  const [listResult, verboseResult] = await Promise.all([
    runProcess({
      program: 'tar',
      args: ['-tzf', archivePath],
      timeoutMs: TAR_TIMEOUT_MS,
      maxOutputBytes: 4 * 1024 * 1024
    }),
    runProcess({
      program: 'tar',
      args: ['-tvzf', archivePath],
      timeoutMs: TAR_TIMEOUT_MS,
      maxOutputBytes: 8 * 1024 * 1024
    })
  ])
  if (listResult.code !== 0 || verboseResult.code !== 0) {
    throw new Error(
      `Could not inspect release archive: ${listResult.stderr || verboseResult.stderr}`
    )
  }
  for (const rawEntry of listResult.stdout.split(/\r?\n/u)) {
    const entry = rawEntry.trim()
    if (!entry) {
      continue
    }
    if (
      entry.startsWith('/') ||
      entry.includes('\\') ||
      entry.includes('\0') ||
      entry.split('/').some((segment) => segment === '..')
    ) {
      throw new Error(`Refusing unsafe release archive path: ${JSON.stringify(entry)}`)
    }
  }
  for (const rawLine of verboseResult.stdout.split(/\r?\n/u)) {
    if (!rawLine) {
      continue
    }
    const typeChar = rawLine[0]
    if (typeChar !== '-' && typeChar !== 'd') {
      throw new Error(`Refusing non-regular entry in release archive: ${rawLine.slice(0, 80)}`)
    }
  }
}

export async function streamAndHashDownload(
  response: Response,
  destinationPath: string,
  options: {
    onProgress?: (percent: number) => void
    inactivityTimeoutMs?: number
    downloadController?: AbortController
    fileStream?: Writable
  } = {}
): Promise<string> {
  if (!response.body) {
    throw new Error('Release download returned an empty body.')
  }
  const contentLength = Number(response.headers.get('content-length') ?? '')
  const totalBytes = Number.isFinite(contentLength) && contentLength > 0 ? contentLength : null
  const hash = createHash('sha256')
  const fileStream: Writable =
    options.fileStream ?? createWriteStream(destinationPath, { mode: 0o600 })
  const stallTimeoutMs = options.inactivityTimeoutMs ?? DOWNLOAD_STALL_TIMEOUT_MS
  let receivedBytes = 0
  let lastPercent = -1
  let streamError: Error | null = null
  let stallTimer: ReturnType<typeof setTimeout> | null = null

  const onStreamError = (error: Error): void => {
    streamError ??= error
  }
  fileStream.on('error', onStreamError)

  const resetStallTimer = (): void => {
    if (stallTimer) {
      clearTimeout(stallTimer)
    }
    if (!options.downloadController || stallTimeoutMs <= 0) {
      return
    }
    stallTimer = setTimeout(() => {
      options.downloadController?.abort(
        new Error(`Release download stalled for ${stallTimeoutMs}ms.`)
      )
    }, stallTimeoutMs)
  }

  const throwIfStreamFailed = (): void => {
    if (streamError) {
      throw streamError
    }
  }
  const waitForDrain = (): Promise<void> =>
    new Promise<void>((resolve, reject) => {
      if (streamError) {
        reject(streamError)
        return
      }
      const onDrain = (): void => {
        fileStream.off('error', onDrainError)
        resolve()
      }
      const onDrainError = (error: Error): void => {
        fileStream.off('drain', onDrain)
        reject(error)
      }
      fileStream.once('drain', onDrain)
      fileStream.once('error', onDrainError)
    })

  try {
    resetStallTimer()
    for await (const rawChunk of response.body as AsyncIterable<Uint8Array>) {
      resetStallTimer()
      throwIfStreamFailed()
      const chunk = Buffer.from(rawChunk)
      receivedBytes += chunk.byteLength
      if (receivedBytes > MAX_TARBALL_BYTES) {
        throw new Error(`Release archive exceeds maximum size (${MAX_TARBALL_BYTES} bytes).`)
      }
      hash.update(chunk)
      if (!fileStream.write(chunk)) {
        await waitForDrain()
      }
      throwIfStreamFailed()
      if (totalBytes && options.onProgress) {
        const percent = Math.min(100, Math.floor((receivedBytes / totalBytes) * 100))
        if (percent !== lastPercent) {
          lastPercent = percent
          options.onProgress(percent)
        }
      }
    }
    throwIfStreamFailed()
    await new Promise<void>((resolve, reject) => {
      const onEndError = (error: Error): void => reject(error)
      fileStream.once('error', onEndError)
      fileStream.end((error?: Error | null) => {
        fileStream.off('error', onEndError)
        const failure = error ?? streamError
        return failure ? reject(failure) : resolve()
      })
    })
  } catch (error) {
    // Absorb any late async open/close error emitted after destroy.
    fileStream.on('error', () => undefined)
    fileStream.destroy()
    throw streamError ?? error
  } finally {
    if (stallTimer) {
      clearTimeout(stallTimer)
    }
    fileStream.off('error', onStreamError)
  }
  return hash.digest('hex')
}

export async function downloadAndExtractOrcadRelease(options: {
  userDataPath: string
  release: OrcadReleaseTarget
  baseUrlOverride?: string
  onProgress?: (percent: number) => void
  signal?: AbortSignal
  inactivityTimeoutMs?: number
  fetcher?: typeof fetch
}): Promise<ExtractedOrcadRelease> {
  const { allowLoopbackHttp } = resolveOrcadReleaseBaseUrl(
    options.baseUrlOverride ?? process.env[ORCAD_UPDATE_RELEASE_BASE_URL_TEST_ENV]
  )
  const remoteRoot = join(options.userDataPath, ORCAD_REMOTE_DIRNAME)
  const stagingName = `${ORCAD_STAGING_DIR_PREFIX}${randomUUID()}`
  const stagingDir = join(remoteRoot, stagingName)
  const archivePath = join(stagingDir, options.release.assetName)
  const extractDir = join(stagingDir, 'extracted')

  await cleanupStaleOrcadStagingDirs(options.userDataPath, stagingName)
  await mkdir(extractDir, { recursive: true, mode: 0o700 })
  const downloadController = new AbortController()
  const combinedSignal = options.signal
    ? AbortSignal.any([options.signal, downloadController.signal])
    : downloadController.signal
  try {
    const { response } = await fetchWithVerifiedRedirects(options.release.tarballUrl, {
      method: 'GET',
      allowLoopbackHttp,
      signal: combinedSignal,
      headersTimeoutOnly: true,
      fetcher: options.fetcher
    })
    if (!response.ok) {
      await response.body?.cancel().catch(() => undefined)
      throw new Error(`Failed to download ${options.release.assetName} (HTTP ${response.status}).`)
    }
    const actualSha256 = await streamAndHashDownload(response, archivePath, {
      onProgress: options.onProgress,
      inactivityTimeoutMs: options.inactivityTimeoutMs,
      downloadController
    })
    if (actualSha256 !== options.release.expectedSha256.toLowerCase()) {
      throw new Error(
        `SHA-256 mismatch for ${options.release.assetName}: expected ${options.release.expectedSha256}, got ${actualSha256}.`
      )
    }

    await verifyTarArchiveSafety(archivePath)
    const extractResult = await runProcess({
      program: 'tar',
      args: ['-xzf', archivePath, '-C', extractDir],
      timeoutMs: TAR_TIMEOUT_MS,
      maxOutputBytes: 256 * 1024
    })
    if (extractResult.code !== 0) {
      throw new Error(`Failed to extract ${options.release.assetName}: ${extractResult.stderr}`)
    }

    const entries = await readdir(extractDir, { withFileTypes: true })
    const dirs = entries.filter((entry) => entry.isDirectory())
    if (dirs.length !== 1) {
      throw new Error(
        `Expected one top-level directory in ${options.release.assetName}, found ${dirs.length}.`
      )
    }
    const topDir = join(extractDir, dirs[0].name)
    const versionInfo = parseOrcadServerTarballVersionFile(
      await readFile(join(topDir, 'VERSION'), 'utf8')
    )
    if (!versionInfo) {
      throw new Error(`Release archive ${options.release.assetName} has an invalid VERSION file.`)
    }
    const orcadDir = join(topDir, 'orcad')
    const fullVersion = (await readFile(join(orcadDir, ORCAD_VERSION_FILENAME), 'utf8')).trim()
    if (!FULL_VERSION_PATTERN.test(fullVersion) || fullVersion !== versionInfo.orcadVersion) {
      throw new Error(
        `Release archive orcad/.version (${fullVersion}) does not match VERSION (${versionInfo.orcadVersion}).`
      )
    }
    const nodeSha256 = (
      await readFile(join(orcadDir, ORCAD_NODE_RUNTIME_MARKER_FILENAME), 'utf8')
    ).trim()
    if (!SHA256_PATTERN.test(nodeSha256)) {
      throw new Error('Release archive has an invalid orcad/.runtime-node digest.')
    }
    const bundledNodeExecutablePath = join(
      topDir,
      ORCAD_RUNTIMES_DIRNAME,
      `${ORCAD_NODE_RUNTIME_DIR_PREFIX}${nodeSha256}`,
      ...ORCAD_NODE_RUNTIME_POSIX_EXECUTABLE.split('/')
    )
    await stat(bundledNodeExecutablePath)
    return {
      stagingDir,
      topDir,
      orcadDir,
      appVersion: versionInfo.appVersion,
      fullVersion,
      nodeVersion: versionInfo.nodeVersion,
      nodeSha256,
      bundledNodeExecutablePath
    }
  } catch (error) {
    await rm(stagingDir, { recursive: true, force: true }).catch(() => undefined)
    throw error
  }
}
