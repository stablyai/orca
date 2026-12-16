import type { CdpCookie } from '../browser-cdp-cookie'
import type { CookieImportChanges } from '../refresh/cookie-import-fingerprints'
import type { BrowserCookieImportResult } from '../../../../shared/browser/workspaces/browser-workspace-types'
import type { CookieImportRecord } from '../refresh/cookie-import-record-model'
import type { EncryptionKeyResult } from '../sources/chromium-encryption-key-contract'
import type { CookieClearStore, CookieImportWriteStore } from '../storage/cookie-store-contracts'

export type CookieImportSessionStore = CookieClearStore &
  CookieImportWriteStore & { dispose: () => void }

export type CookieImportTarget = {
  partition: string
  // Reuse the Electron Session as the lock key across import paths; a fresh adapter would not serialize.
  mutationLockOwner: object
  openWriteStore: (options?: {
    signal?: AbortSignal
    canWrite?: () => boolean
  }) => CookieImportSessionStore | Promise<CookieImportSessionStore>
  flushStore?: () => Promise<void>
}

export type CookieImportOptions = {
  canReportPartitionSkippedCookies?: boolean
  /** Optional shared key resolver so multi-category imports avoid prompting the OS keychain twice. */
  getEncryptionKey?: () => Promise<EncryptionKeyResult | null>
  /** Optional abort signal checked before persistent cookie-store writes begin. */
  signal?: AbortSignal
  /** Sites (registrable domains, from parseCookieImportSites) to import; undefined imports all. */
  sites?: readonly string[]
  /** Re-import the jar's recorded sites from their recorded source instead of a normal import. */
  refresh?: {
    record: CookieImportRecord
    changedSites?: readonly string[]
    /** The CLI's explicit --include-changed applies to all recorded sites. */
    includeChanged?: boolean
  }
  /** Recheck the approved record and live sign-ins under the mutation lock. */
  refreshSites?: (snapshot?: readonly CdpCookie[]) => Promise<readonly string[] | null>
  /** Submission and confirmed changes for this import only, never part of the public summary. */
  changes?: CookieImportChanges
  /** Record the jar before releasing the writer's lock to another import. */
  finishWrite?: (
    result: Extract<BrowserCookieImportResult, { ok: true }>
  ) => Promise<BrowserCookieImportResult>
  /** Optional fence checked inside the jar mutation lock right before writing cookies. */
  shouldWrite?: () => boolean
  /** Pre-captured partition import generation from request entry so mid-flight clears invalidate older imports. */
  expectedGeneration?: number
}
