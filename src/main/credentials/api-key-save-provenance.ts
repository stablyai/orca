import { createHash } from 'node:crypto'
import { mkdir, readFile, rm } from 'node:fs/promises'
import { hardenCredentialFile, stageCredentialFile } from './credential-file-io'
import { lock as acquireFileLock } from '../../shared/filesystem/file-lock'

export type SavedProvenance = 'os-sealed' | 'sealed' | 'plaintext'

export function envelopeHash(raw: Buffer): string {
  return createHash('sha256').update(raw).digest('hex')
}

function isRecordValue(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** Save-time provenance from the sidecar, only when it hash-matches the exact saved envelope. */
export async function readSavedProvenance(
  provenancePath: string,
  rawHash: string | null
): Promise<SavedProvenance | null> {
  if (rawHash === null) {
    return null
  }
  try {
    const parsed: unknown = JSON.parse(await readFile(provenancePath, 'utf8'))
    if (!isRecordValue(parsed)) {
      return null
    }
    if (parsed.version !== 1 || parsed.sha256 !== rawHash) {
      return null
    }
    return parsed.provenance === 'os-sealed' ||
      parsed.provenance === 'sealed' ||
      parsed.provenance === 'plaintext'
      ? parsed.provenance
      : null
  } catch {
    return null
  }
}

/**
 * Binds provenance to the surviving envelope: verifies the staged bytes are still current
 * before writing the sidecar and again after, dropping only our own stale sidecar if a
 * non-compliant writer replaced the envelope mid-sequence.
 */
export function createSavedProvenanceRecorder({
  envelopePath,
  provenancePath,
  providerLabel,
  logScope
}: {
  envelopePath: () => string
  provenancePath: () => string
  providerLabel: string
  logScope: string
}): (envelopeText: string, provenance: SavedProvenance) => Promise<void> {
  async function currentEnvelopeHash(): Promise<string | null> {
    try {
      return envelopeHash(await readFile(envelopePath()))
    } catch {
      return null
    }
  }
  return async (envelopeText, provenance) => {
    try {
      const expectedHash = envelopeHash(Buffer.from(envelopeText, 'utf8'))
      if ((await currentEnvelopeHash()) !== expectedHash) {
        return
      }
      await writeSavedProvenance(provenancePath(), envelopeText, provenance)
      if ((await currentEnvelopeHash()) !== expectedHash) {
        if ((await readSavedProvenance(provenancePath(), expectedHash)) !== null) {
          await rm(provenancePath(), { force: true })
        }
      }
    } catch (error) {
      // The envelope is saved; without provenance its protection honestly reads as unknown.
      console.warn(`[${logScope}] Failed to record ${providerLabel} API key provenance`, error)
    }
  }
}

/** Envelope and its provenance sidecar must land as one cross-process unit. */
export async function withCrossProcessSaveLock<T>(
  envelopePath: string,
  lockDirectory: string,
  run: () => Promise<T>
): Promise<T> {
  await mkdir(lockDirectory, { recursive: true, mode: 0o700 })
  // Recursive mkdir leaves an existing owned directory's mode alone; restore 0700 first
  // or lock creation fails EACCES where staging previously repaired the directory.
  await hardenCredentialFile(envelopePath)
  const release = await acquireFileLock(envelopePath, {
    stale: 30_000,
    retries: { retries: 40, minTimeout: 25, maxTimeout: 250, maxRetryTime: 10_000 }
  })
  try {
    return await run()
  } finally {
    await release()
  }
}

/** Record provenance beside the envelope it describes; callers log failures (status then reads unknown). */
export async function writeSavedProvenance(
  provenancePath: string,
  envelopeText: string,
  provenance: SavedProvenance
): Promise<void> {
  await stageCredentialFile(
    provenancePath,
    JSON.stringify({
      version: 1,
      sha256: envelopeHash(Buffer.from(envelopeText, 'utf8')),
      provenance
    }),
    { durable: true }
  )
}
