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

// Coarse file timestamps can hide same-size writes in the current tick.
export function historyFileSettleCutoff(): bigint {
  return BigInt(Date.now() - 3_000)
}

export function historyFileSignature(info: BigIntStats): string {
  return `${info.dev}:${info.ino}:${info.size}:${info.mtimeNs}:${info.ctimeNs}`
}
