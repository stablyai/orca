import type { CdpCookie } from '../browser-cdp-cookie'
import { exactCookieIdentity, savedCookieLiveSignature } from './browser-session-cookie-scopes'

// Keep exclusions with their ciphertext, even when another keychain moves it to an alternate slot.
export type SnapshotSlot =
  | string
  | { sealed: string; excludedRows: number[]; excludeGoogle?: boolean }
export type OpenSnapshotSlot = {
  sealed: string
  rows: readonly (CdpCookie | null)[]
}

export function isSnapshotSlot(value: unknown): value is SnapshotSlot {
  return (
    typeof value === 'string' ||
    (typeof value === 'object' &&
      value !== null &&
      'sealed' in value &&
      typeof value.sealed === 'string' &&
      (!('excludeGoogle' in value) || typeof value.excludeGoogle === 'boolean') &&
      'excludedRows' in value &&
      Array.isArray(value.excludedRows) &&
      value.excludedRows.every((index) => Number.isSafeInteger(index) && index >= 0))
  )
}

export function sealedBytes(slot: SnapshotSlot): string {
  return typeof slot === 'string' ? slot : slot.sealed
}

export function excludeGoogleFromSlot(slot: SnapshotSlot): SnapshotSlot {
  return typeof slot === 'string'
    ? { sealed: slot, excludedRows: [], excludeGoogle: true }
    : slot.excludeGoogle
      ? slot
      : { ...slot, excludeGoogle: true }
}

export function persistedSlot({ sealed, rows }: OpenSnapshotSlot): SnapshotSlot {
  const excludedRows = rows.flatMap((row, index) => (row === null ? [index] : []))
  return excludedRows.length ? { sealed, excludedRows } : sealed
}

/** During a keychain outage only a subset of the previous sealed image can be made durable. */
export function pruneSnapshotSlot(
  previous: OpenSnapshotSlot,
  cookies: readonly CdpCookie[]
): OpenSnapshotSlot | null {
  const kept = new Set(cookies)
  const live = new Map(
    cookies.map((cookie) => [exactCookieIdentity(cookie), savedCookieLiveSignature(cookie)])
  )
  const rows = previous.rows.map((row) => {
    if (!row || kept.has(row)) {
      return row
    }
    const identity = exactCookieIdentity(row)
    if (identity === null || live.get(identity) !== savedCookieLiveSignature(row)) {
      return null
    }
    live.delete(identity)
    return row
  })
  return rows.some(Boolean) ? { sealed: previous.sealed, rows } : null
}
