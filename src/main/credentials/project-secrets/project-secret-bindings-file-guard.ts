import fs from 'node:fs/promises'
import type { HostProjectSecretBinding } from '../../../shared/project/secrets/project-secret-types'
import { foldLegacyRemoteBindings } from './bitbucket-binding-fold'

export type PersistedSecretBindingsFile = {
  version: 1
  bindings: HostProjectSecretBinding[]
  /** Base64-encoded encrypted blobs keyed by `sealedRef`. Never leaves this host. */
  sealedBlobs: Record<string, string>
}

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

export function emptyBindingsFile(): PersistedSecretBindingsFile {
  return { version: 1, bindings: [], sealedBlobs: {} }
}

export function normalizeBindingsFile(parsed: unknown): PersistedSecretBindingsFile | null {
  if (!isObject(parsed)) {
    return null
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: parsed is verified non-null object
  const record = parsed as Partial<PersistedSecretBindingsFile>
  const rawBindings = Array.isArray(record.bindings) ? record.bindings : []
  // Strip legacy plaintext hint fields from persisted host-vault bindings on read.
  const bindings = rawBindings.map((entry) =>
    entry.value.kind === 'host-vault'
      ? { ...entry, value: { kind: 'host-vault' as const, sealedRef: entry.value.sealedRef } }
      : entry
  )
  const sealedBlobs = record.sealedBlobs
  return {
    version: 1,
    bindings: foldLegacyRemoteBindings(bindings),
    sealedBlobs: isObject(sealedBlobs) ? sealedBlobs : {}
  }
}

const UNREADABLE = 'Project secret bindings file is unreadable; not replacing it'

/**
 * The bindings file for a write, normalized from the bytes that were validated; empty only when
 * it is missing. Reads fall back to an empty file, so without this a write would replace bindings
 * it couldn't read.
 */
export async function readBindingsForWrite(filePath: string): Promise<PersistedSecretBindingsFile> {
  let raw: string
  try {
    raw = await fs.readFile(filePath, 'utf8')
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') {
      return emptyBindingsFile()
    }
    throw error
  }
  const parsed: unknown = JSON.parse(raw)
  const bindings = isObject(parsed) ? (parsed.bindings ?? []) : null
  const sealedBlobs = isObject(parsed) ? (parsed.sealedBlobs ?? {}) : null
  if (
    !Array.isArray(bindings) ||
    !bindings.every((entry) => isObject(entry) && isObject(entry.value)) ||
    !isObject(sealedBlobs)
  ) {
    throw new Error(UNREADABLE)
  }
  const file = normalizeBindingsFile(parsed)
  if (file === null) {
    throw new Error(UNREADABLE)
  }
  return file
}
