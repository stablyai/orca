import type { BigIntStats } from 'node:fs'

export type BrowserHistoryReadScope = {
  rendererId: number
  purpose: 'preview' | 'import'
  /** The opaque profile ID is unique to a single folder selection. */
  folderId?: string
}

export type BrowserHistorySource = {
  database: string
  wal: string | null
  journal: string | null
  nonce?: string
}

export function historyFileSignature(info: BigIntStats): string {
  return `${info.dev}:${info.ino}:${info.size}:${info.mtimeNs}:${info.ctimeNs}`
}
