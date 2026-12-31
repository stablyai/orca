import type { BigIntStats } from 'node:fs'

export type InstalledHistoryRead = {
  rendererId: number
  purpose: 'preview' | 'import'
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
