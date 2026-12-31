import { createHash, randomUUID } from 'node:crypto'
import { constants, createReadStream, createWriteStream } from 'node:fs'
import {
  access,
  chmod,
  mkdir,
  open,
  readFile,
  rename,
  rm,
  statfs,
  writeFile
} from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { Transform } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { setTimeout as delay } from 'node:timers/promises'
import { createZstdDecompress } from 'node:zlib'
import { runProcess } from '@orca/process-host'
import { DAEMON_JIT_RUNTIME_NAME } from '#shared/runtime/desktop-bun-aot-runtime'
import { buildOrcaInternalChildArgs } from '#shared/runtime/orcad-internal-child'
import { normalizeTagToVersion } from '#shared/updater/release-channel'
import {
  pickAllowedEnv,
  RUNTIME_ENV_ALLOWLIST
} from '../ai-vault/scan-service/session-scanner-service-env'
import { describeBinary } from './bun-aot-first-run-scan'
import { fetchChecksumText, parseSha256Line } from './bun-aot-runtime-checksum'
import { bunAotRuntimeInstallPath, releaseAssetUrl } from './bun-aot-runtime-download'
import {
  BunAotDownloadError,
  DEFAULT_READ_IDLE_TIMEOUT_MS,
  streamBinaryWithRetries,
  throwIfAborted
} from './bun-aot-runtime-stream'
import {
  isUnfinishedCheck,
  keepDownload,
  takeKeptDownload,
  type KeptDownload
} from './daemon-jit-unfinished-check'

const MIB = 1024 * 1024
/** About twice today's sizes (37 MB packed, 92 MB unpacked); `free` leaves room for the user after both are on disk. */
const DAEMON_LIMITS: PackedDownloadLimits = {
  packed: 80 * MIB,
  unpacked: 200 * MIB,
  free: 512 * MIB
}
const SELF_CHECK_TIMEOUT_MS = 30_000
const BUSY_FILE_RETRIES = 20
const BUSY_FILE_RETRY_MS = 50

export function daemonJitInstallPath(userDataPath: string, appVersion: string): string {
  const exeSuffix = process.platform === 'win32' ? '.exe' : ''
  return join(
    dirname(bunAotRuntimeInstallPath(userDataPath, normalizeTagToVersion(appVersion))),
    `${DAEMON_JIT_RUNTIME_NAME}${exeSuffix}`
  )
}

export function daemonJitDownloadUrl(appVersion: string): string {
  return (
    process.env.ORCA_DAEMON_JIT_RUNTIME_URL?.trim() ||
    releaseAssetUrl(
      appVersion,
      `${DAEMON_JIT_RUNTIME_NAME}-${process.platform}-${process.arch}.zst`
    )
  )
}

function asDownloadError(
  error: unknown,
  code: 'write_error' | 'unpack_failed'
): BunAotDownloadError {
  if (error instanceof BunAotDownloadError) {
    return error
  }
  const isFull = error instanceof Error && 'code' in error && error.code === 'ENOSPC'
  return new BunAotDownloadError(
    isFull ? 'no_space' : code,
    error instanceof Error ? error.message : String(error)
  )
}

async function sha256Of(path: string, signal: AbortSignal): Promise<string> {
  const hash = createHash('sha256')
  await pipeline(createReadStream(path), hash, { signal })
  return hash.digest('hex')
}

async function unpack(
  packedPath: string,
  outPath: string,
  maxBytes: number,
  signal: AbortSignal
): Promise<string> {
  const hash = createHash('sha256')
  let bytes = 0
  const meter = new Transform({
    transform(chunk: Buffer, _encoding, done) {
      bytes += chunk.byteLength
      if (bytes > maxBytes) {
        done(new BunAotDownloadError('too_large', 'The unpacked download is too large.'))
        return
      }
      hash.update(chunk)
      done(null, chunk)
    }
  })
  try {
    await pipeline(
      createReadStream(packedPath),
      createZstdDecompress(),
      meter,
      createWriteStream(outPath, { flags: 'wx', mode: 0o600 }),
      { signal }
    )
  } catch (error) {
    throwIfAborted(signal)
    throw asDownloadError(error, 'unpack_failed')
  }
  return hash.digest('hex')
}

const checkedMarkerPath = (binaryPath: string): string => `${binaryPath}.checked`

/** The file that passed the self-check, unchanged since. Needs no run, so a launch can wait for it. */
export async function isCheckedDaemonJitRuntime(binaryPath: string): Promise<boolean> {
  try {
    const [marker, binary] = await Promise.all([
      readFile(checkedMarkerPath(binaryPath), 'utf8'),
      describeBinary(binaryPath),
      access(binaryPath, constants.X_OK)
    ])
    return marker === binary
  } catch {
    return false
  }
}

export async function removeDaemonJitRuntime(binaryPath: string): Promise<void> {
  await rm(checkedMarkerPath(binaryPath), { force: true })
  await rm(binaryPath, { force: true })
}

/** On Linux another child, forked while the file was being written, holds it open until its own exec. */
async function runOnceNotBusy(
  options: Parameters<typeof runProcess>[0],
  signal: AbortSignal
): ReturnType<typeof runProcess> {
  for (let retriesLeft = BUSY_FILE_RETRIES; ; retriesLeft -= 1) {
    try {
      return await runProcess(options)
    } catch (error) {
      const isBusy = error instanceof Error && 'code' in error && error.code === 'ETXTBSY'
      if (!isBusy || retriesLeft === 0) {
        throw error
      }
      await delay(BUSY_FILE_RETRY_MS, undefined, { signal })
    }
  }
}

/** Proves on this computer that the file runs, is this version's build, and loads the whole daemon. */
export async function selfCheckDaemonJitRuntime(
  binaryPath: string,
  appVersion: string,
  signal: AbortSignal
): Promise<void> {
  const expected = `${normalizeTagToVersion(appVersion)} ${process.platform}-${process.arch}`
  const env = pickAllowedEnv(RUNTIME_ENV_ALLOWLIST, process.env, process.platform)
  const run = async (args: string[], extraEnv: Record<string, string>): Promise<string> => {
    const result = await runOnceNotBusy(
      {
        program: binaryPath,
        args,
        timeoutMs: SELF_CHECK_TIMEOUT_MS,
        maxOutputBytes: 4096,
        env: { ...env, ...extraEnv },
        signal
      },
      signal
    )
    throwIfAborted(signal)
    if (result.timedOut) {
      throw new BunAotDownloadError(
        'self_check_timeout',
        `The daemon runtime gave no answer within ${String(SELF_CHECK_TIMEOUT_MS)} ms.`
      )
    }
    return result.code === 0 ? result.stdout.trim() : `exit ${String(result.code)}`
  }
  let answer: string
  try {
    answer = await run(['--identity'], {})
    if (answer === expected) {
      const loaded = await run(buildOrcaInternalChildArgs('daemon-entry', []), {
        ORCA_DAEMON_ENTRY_LOAD_CHECK: '1'
      })
      answer = loaded === '' ? expected : loaded
    }
  } catch (error) {
    throwIfAborted(signal)
    if (isUnfinishedCheck(error)) {
      throw error
    }
    answer = error instanceof Error ? error.message : String(error)
  }
  if (answer !== expected) {
    throw new BunAotDownloadError(
      'self_check_failed',
      `The daemon runtime answered "${answer.slice(0, 120)}", expected "${expected}".`
    )
  }
}

export type PackedDownloadLimits = { packed: number; unpacked: number; free: number }

export type DaemonJitInstallOptions = {
  url: string
  appVersion: string
  signal: AbortSignal
  isWanted: () => boolean
  retryDelayMs?: number
}

/** Downloads one version's asset to its own temporary file and hands over only bytes that match both checksums. */
export async function withDownloadedDaemonJit(
  options: Omit<DaemonJitInstallOptions, 'appVersion'> & {
    limits?: PackedDownloadLimits
    /** Moves the verified packed file here instead of deleting it. */
    keepPackedAt?: string
    /** Where the packed file waits for the next app start if its check runs out of time. */
    kept?: KeptDownload
  },
  attempt: string,
  publish: (unpackedPath: string, signal: AbortSignal, unpackedSha256: string) => Promise<void>
): Promise<{ downloadedBytes: number }> {
  const { url, retryDelayMs, limits = DAEMON_LIMITS, kept } = options
  const packedPath = `${attempt}.zst.download.tmp`
  const unpackedPath = `${attempt}.download.tmp`
  const refusal = new AbortController()
  const signal = AbortSignal.any([options.signal, refusal.signal])
  let tooLarge = false
  try {
    const volume = await statfs(dirname(attempt))
    if (volume.bavail * volume.bsize < limits.free) {
      throw new BunAotDownloadError('no_space', 'Not enough free disk space for the runtime.')
    }
    // First, so a release missing its checksum never costs the large download.
    const keptChecksums = kept ? await takeKeptDownload(kept, packedPath) : null
    const checksums =
      keptChecksums ?? (await fetchChecksumText(`${url}.sha256`, signal, retryDelayMs))
    const [packedLine = '', unpackedLine = ''] = checksums.split('\n')
    const packedSha = parseSha256Line(packedLine)
    const unpackedSha = parseSha256Line(unpackedLine)
    const download = {
      url,
      tmpPath: packedPath,
      signal,
      readIdleTimeoutMs: DEFAULT_READ_IDLE_TIMEOUT_MS,
      retryDelayMs,
      onProgress: (bytes: number, total: number | null) => {
        tooLarge ||= Math.max(bytes, total ?? 0) > limits.packed
        if (tooLarge || !options.isWanted()) {
          refusal.abort()
        }
      }
    }
    const { downloadedBytes, actualSha } =
      keptChecksums === null
        ? await streamBinaryWithRetries(download)
        : { downloadedBytes: 0, actualSha: await sha256Of(packedPath, signal) }
    if (packedSha !== actualSha) {
      throw new BunAotDownloadError(
        'checksum_mismatch',
        'The download does not match its checksum.'
      )
    }
    if (unpackedSha !== (await unpack(packedPath, unpackedPath, limits.unpacked, signal))) {
      throw new BunAotDownloadError('checksum_mismatch', 'The unpacked file does not match.')
    }
    if (options.keepPackedAt) {
      await rename(packedPath, options.keepPackedAt)
    } else if (!kept) {
      await rm(packedPath, { force: true })
    }
    try {
      await publish(unpackedPath, signal, unpackedSha)
    } catch (error) {
      if (kept && isUnfinishedCheck(error)) {
        await keepDownload(kept, packedPath, checksums).catch(() => {})
      }
      throw error
    }
    return { downloadedBytes }
  } catch (error) {
    if (tooLarge) {
      throw new BunAotDownloadError('too_large', 'The download is too large.')
    }
    throwIfAborted(signal)
    throw asDownloadError(error, 'write_error')
  } finally {
    await Promise.all(
      [packedPath, unpackedPath].map((path) => rm(path, { force: true }).catch(() => {}))
    )
  }
}

export function throwIfUnwanted(
  { isWanted }: Pick<DaemonJitInstallOptions, 'isWanted'>,
  signal: AbortSignal
): void {
  throwIfAborted(signal)
  if (!isWanted()) {
    throw new BunAotDownloadError('aborted', 'The runtime is no longer wanted.')
  }
}

/**
 * Downloads, verifies and publishes one version's daemon runtime. Every attempt uses its own
 * temporary files, so app instances sharing this folder cannot damage each other's.
 */
export async function installDaemonJitRuntime(
  options: DaemonJitInstallOptions & { installPath: string }
): Promise<{ downloadedBytes: number }> {
  const { installPath, appVersion } = options
  await mkdir(dirname(installPath), { recursive: true }).catch((error: unknown) => {
    throw asDownloadError(error, 'write_error')
  })
  const attempt = `${installPath}.${String(process.pid)}.${randomUUID().slice(0, 8)}`
  return withDownloadedDaemonJit(options, attempt, async (unpackedPath, signal) => {
    // A power cut after the rename must not leave an empty file under the final name.
    const file = await open(unpackedPath, 'r+')
    await file.sync().finally(() => file.close())
    await chmod(unpackedPath, 0o755)
    await selfCheckDaemonJitRuntime(unpackedPath, appVersion, signal)
    throwIfUnwanted(options, signal)
    await rename(unpackedPath, installPath)
    await writeFile(checkedMarkerPath(installPath), await describeBinary(installPath))
  })
}
