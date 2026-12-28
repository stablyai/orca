import type { KeyedJsonRow } from '../../../sqlite/row-cache/keyed-json-row-plan'

export type KeyedRowCacheWrite = {
  path: string
  schemaVersion: number
  legacyPath?: string
  busyTimeoutMs?: number
} & (
  | { rows: KeyedJsonRow[]; importReceipt?: string }
  | { changes: [string, string | null][]; reinsertKeys?: string[] }
)

export type GitHubCacheWriterRequest =
  | {
      id: number
      dataFile: string
      rows: KeyedJsonRow[]
      busyTimeoutMs: number
      importedLegacyFileHash: string | null
    }
  | (KeyedRowCacheWrite & { id: number; kind: 'row-cache' })

/** `busy`: another connection held the lock; the caller backs off quietly and retries. */
export type GitHubCacheWriterResponse =
  | { id: number; ok: true; needsFullRows?: true }
  | { id: number; ok: false; error: string; busy: boolean }
