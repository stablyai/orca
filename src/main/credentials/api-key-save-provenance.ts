import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { stageCredentialFile } from './credential-file-io'

export type SavedProvenance = 'os-sealed' | 'sealed' | 'plaintext'

export function envelopeHash(raw: Buffer): string {
  return createHash('sha256').update(raw).digest('hex')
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
    const parsed = JSON.parse(await readFile(provenancePath, 'utf8')) as {
      version?: unknown
      sha256?: unknown
      provenance?: unknown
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
