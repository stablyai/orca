import { createHash } from 'node:crypto'
import { open, rm } from 'node:fs/promises'
import { relative } from 'node:path'
import { runProcess } from '@orca/process-host'
import type { ProcessResult } from '@orca/process-host/process-spec'
import { writeAll } from '#shared/archives/archive-file-write'
import { waitForPromiseWithSignal } from '#shared/concurrency/abort-signal-reason'
import { isDefinitiveAbsence } from '#shared/errors/definitive-filesystem-absence'
import { getTarProgram, getZipExtractorCommand } from '#shared/archives/zip-extractor-command'
import type { MainHttpClient } from '../network/http-client'
import { isRetryableDownloadError, type HttpStatusError } from '../network/transient-download-error'
import type { PinnedRuntimeArchive, PinnedRuntimeExecutable } from './pinned-runtime-materializer'

/** Hex digest of a download; npm publishes only a sha512 (its `dist.integrity`). */
export type ArchiveDigest = { archiveSha256: string } | { archiveSha512: string }

export type VerifiedArchive = Omit<PinnedRuntimeArchive, 'archiveSha256'> & ArchiveDigest

const MAX_RUNTIME_ARCHIVE_BYTES = 200 * 1024 * 1024
export const RUNTIME_ARCHIVE_RETRY_DELAYS_MS = [1_000, 3_000, 9_000]

/** Missing/misconfigured extractors need actionable errors; an unset or existing cwd means ENOENT/ENOTDIR identifies the program. */
/** Without `member`, a tar.gz extracts whole. */
export async function extractRuntimeArchive(
  runtime: Pick<PinnedRuntimeExecutable, 'label'> & { member?: string },
  archivePath: string,
  extractDir: string,
  signal?: AbortSignal,
  timeoutMs = 120_000
): Promise<ProcessResult> {
  const { label } = runtime
  // Windows tar reads its arguments in the system code page, which can lack letters of the user's folder; cwd keeps them.
  const cwd = process.platform === 'win32' ? extractDir : undefined
  const archive = cwd ? relative(cwd, archivePath) : archivePath
  const destination = cwd ? '.' : extractDir
  const command = archivePath.endsWith('.zip')
    ? getZipExtractorCommand(archive, destination)
    : {
        file: getTarProgram(),
        args: ['-xzf', archive, '-C', destination, ...(runtime.member ? [runtime.member] : [])],
        label: 'tar'
      }
  try {
    return await runProcess({
      program: command.file,
      args: command.args,
      cwd,
      timeoutMs,
      signal
    })
  } catch (error) {
    if (isDefinitiveAbsence(error)) {
      const override = archivePath.endsWith('.zip')
        ? ', or set ORCA_UNZIP_BIN to an unzip-compatible extractor.'
        : '.'
      throw new Error(
        `${label} archive extraction could not run ${command.file}: install ${command.label}${override}`,
        { cause: error }
      )
    }
    throw error
  }
}

/** Proven asset mismatch cannot recover through network retries. */
export class ReleaseMismatchError extends Error {}

/** Blame the release only for proven mismatch; transport failures remain network errors. */
export function downloadFailureMessage(label: string, error: unknown): string {
  return error instanceof ReleaseMismatchError
    ? `The ${label} download didn't match the release Orca expects, so nothing was installed. Updating Orca may fix this.`
    : `Couldn't download ${label}. Check your network connection or proxy, then try again.`
}

export async function downloadVerifiedArchive(
  archive: VerifiedArchive,
  destination: string,
  fetcher: MainHttpClient['fetch'],
  signal?: AbortSignal,
  retryDelaysMs: readonly number[] = RUNTIME_ARCHIVE_RETRY_DELAYS_MS,
  /** Restart from zero on each attempt. */
  onBytes?: (bytes: number) => void,
  connectTimeoutMs?: number,
  /** The size the server declared, once each attempt is answered; null when it named none. */
  onTotalBytes?: (bytes: number | null) => void
): Promise<void> {
  for (let attempt = 0; ; attempt += 1) {
    try {
      await downloadVerifiedArchiveOnce(
        archive,
        destination,
        fetcher,
        signal,
        onBytes,
        connectTimeoutMs,
        onTotalBytes
      )
      return
    } catch (error) {
      const delay = retryDelaysMs[attempt]
      if (delay === undefined || signal?.aborted || !isRetryableDownloadError(error)) {
        throw error
      }
      console.warn(
        `[ssh] ${archive.label} download failed; retrying in ${delay}ms (attempt ${attempt + 2}):`,
        error instanceof Error ? error.message : error
      )
      // Each attempt opens exclusively, so remove partial bytes before retrying.
      await rm(destination, { force: true })
      await waitForPromiseWithSignal(new Promise((resolve) => setTimeout(resolve, delay)), signal)
    }
  }
}

async function downloadVerifiedArchiveOnce(
  archive: VerifiedArchive,
  destination: string,
  fetcher: MainHttpClient['fetch'],
  signal?: AbortSignal,
  onBytes?: (bytes: number) => void,
  connectTimeoutMs?: number,
  onTotalBytes?: (bytes: number | null) => void
): Promise<void> {
  const { label, url } = archive
  const [algorithm, expected] =
    'archiveSha512' in archive
      ? ['sha512', archive.archiveSha512]
      : ['sha256', archive.archiveSha256]
  const maxBytes = archive.maxArchiveBytes ?? MAX_RUNTIME_ARCHIVE_BYTES
  const stall = new AbortController()
  const downloadSignal = signal ? AbortSignal.any([signal, stall.signal]) : stall.signal
  const stalled: HttpStatusError = Object.assign(new Error(`${label} download stalled`), {
    retryable: true
  })
  const stallTimer = setTimeout(() => stall.abort(stalled), 120_000)
  // A dropped connection never answers; retrying it would only repeat the wait.
  const unanswered: HttpStatusError = Object.assign(
    new Error(`${label} download got no response within ${(connectTimeoutMs ?? 0) / 1000} s`),
    { retryable: false }
  )
  const connectTimer =
    connectTimeoutMs === undefined
      ? undefined
      : setTimeout(() => stall.abort(unanswered), connectTimeoutMs)
  try {
    // Verified files own the cache; no-store lets Remove free space and retries refetch.
    const response = await fetcher(url, {
      redirect: 'follow',
      cache: 'no-store',
      signal: downloadSignal
    }).finally(() => clearTimeout(connectTimer))
    if (!response.ok || !response.body) {
      await response.body?.cancel().catch(() => undefined)
      const text = `${label} download failed: ${response.status} ${response.statusText}`
      const missing = response.status === 404 || response.status === 410
      throw Object.assign(missing ? new ReleaseMismatchError(text) : new Error(text), {
        httpStatusCode: response.status
      })
    }
    // Content-Length may describe compressed bytes; cap/hash the decoded body separately.
    const encoding = response.headers.get('content-encoding')?.trim().toLowerCase() || 'identity'
    const declaredLength = Number(response.headers.get('content-length'))
    if (encoding === 'identity' && Number.isFinite(declaredLength) && declaredLength > maxBytes) {
      await response.body.cancel().catch(() => undefined)
      throw new ReleaseMismatchError(`${label} download exceeded the archive size limit`)
    }
    onTotalBytes?.(encoding === 'identity' && declaredLength > 0 ? declaredLength : null)
    const handle = await open(destination, 'wx', 0o600).catch(async (error) => {
      await response.body?.cancel().catch(() => undefined)
      throw error
    })
    const reader = response.body.getReader()
    const hash = createHash(algorithm)
    let total = 0
    try {
      for (;;) {
        downloadSignal.throwIfAborted()
        const chunk = await waitForPromiseWithSignal(reader.read(), downloadSignal)
        if (chunk.done) {
          break
        }
        if (chunk.value.byteLength > 0) {
          stallTimer.refresh()
        }
        total += chunk.value.byteLength
        onBytes?.(total)
        if (total > maxBytes) {
          throw new ReleaseMismatchError(`${label} download exceeded the archive size limit`)
        }
        hash.update(chunk.value)
        await writeAll(handle, chunk.value)
      }
    } catch (error) {
      await reader.cancel().catch(() => undefined)
      throw error
    } finally {
      await handle.close()
    }
    const actual = hash.digest('hex')
    if (actual !== expected) {
      throw new ReleaseMismatchError(
        `${label} archive checksum mismatch: expected ${expected}, got ${actual}`
      )
    }
  } catch (error) {
    // Normalize fetch’s own AbortError back to our reason (stalled or unanswered) unless the caller canceled.
    const downloadError = stall.signal.aborted && !signal?.aborted ? stall.signal.reason : error
    stall.abort()
    throw downloadError
  } finally {
    clearTimeout(stallTimer)
  }
}
