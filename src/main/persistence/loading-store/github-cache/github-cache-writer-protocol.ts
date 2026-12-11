import type { KeyedJsonRow } from '../../../sqlite/row-cache/keyed-json-row-plan'

export type GitHubCacheWriterRequest = {
  id: number
  dataFile: string
  rows: KeyedJsonRow[]
  busyTimeoutMs: number
  importedLegacyFileHash: string | null
}

/** `busy`: another connection held the lock; the caller backs off quietly and retries. */
export type GitHubCacheWriterResponse =
  | { id: number; ok: true }
  | { id: number; ok: false; error: string; busy: boolean }
