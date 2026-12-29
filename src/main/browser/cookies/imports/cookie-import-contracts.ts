import type { EncryptionKeyResult } from '../sources/chromium-encryption-key-contract'
import type { CookieClearStore, CookieImportWriteStore } from '../storage/cookie-store-contracts'
import type { ValidatedCookie } from '../sources/browser-cookie-validation'
import type { ProtectedCookieSlot } from '../browser-cookie-coordinate'

/** A source's importable cookies, before any jar takes them; `total` counts the rest in scope too. */
export type SourceCookieRead = { cookies: ValidatedCookie[]; total: number }

export type CookieImportSessionStore = CookieClearStore &
  CookieImportWriteStore & { dispose: () => void }

export type CookieImportTarget = {
  partition: string
  // Reuse the Electron Session as the lock key across import paths; a fresh adapter would not serialize.
  mutationLockOwner: object
  openWriteStore: () => CookieImportSessionStore
  flushStore?: () => Promise<void>
}

export type CookieRefreshApproval = {
  partition: string
  generation: number
  browserFamily: string
  profileDirectory: string
  sites: readonly string[]
}

export type CookieImportOptions = {
  canReportPartitionSkippedCookies?: boolean
  /** Optional shared key resolver so multi-category imports avoid prompting the OS keychain twice. */
  getEncryptionKey?: () => Promise<EncryptionKeyResult | null>
  /** Optional abort signal checked before persistent cookie-store writes begin. */
  signal?: AbortSignal
  /** Set false when the caller saves session cookies itself after checking route continuity. */
  saveSessionCookies?: boolean
  /** Sites (registrable domains, from parseCookieImportSites) to import; undefined imports all. */
  sites?: readonly string[]
  /** Re-import the jar's recorded sites from their recorded source instead of a normal import. */
  refresh?: { includeChanged: boolean; approval?: CookieRefreshApproval }
  /** Slots of source cookies that couldn't be read; the jar's own cookie there stays. */
  protectedSlots?: readonly ProtectedCookieSlot[]
  /** Optional fence checked inside the jar mutation lock right before writing cookies. */
  shouldWrite?: () => boolean
}
