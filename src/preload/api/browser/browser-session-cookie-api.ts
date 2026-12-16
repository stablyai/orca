import type { BrowserRouteCookieFailure } from '../../../shared/browser/cookies/browser-route-cookie-recovery'
import type {
  BrowserCookieRefreshOptions,
  BrowserCookieRefreshSource,
  BrowserCookieRefreshTarget
} from '../../../shared/browser/cookies/browser-cookie-refresh'
import type {
  GoogleCookieClearLocalTarget,
  GoogleCookieClearResult
} from '../../../shared/browser/cookies/browser-google-cookie-clear'
import type {
  BrowserClientHostCookieImportArgs,
  BrowserCookieImportResult
} from '../../../shared/browser/workspaces/browser-workspace-types'

export type BrowserSessionCookieApi = {
  /** Null when the environment's pages are not client-hosted on this desktop. */
  sessionImportCookiesForClientHost: (
    args: BrowserClientHostCookieImportArgs
  ) => Promise<BrowserCookieImportResult | null>
  sessionResolvePartition: (args: { profileId: string | null }) => Promise<string | null>
  sessionGoogleCookieClearTarget: (args: {
    profileId: string
    environmentId: string | null
    pairingRevision?: number
  }) => Promise<GoogleCookieClearLocalTarget | null>
  sessionClearGoogleCookies: (
    target: GoogleCookieClearLocalTarget
  ) => Promise<GoogleCookieClearResult>
  /** One profile's jar on this computer. */
  sessionClearCookies: (args: { profileId: string }) => Promise<boolean>
  /** A paired page may fail before its first guest is mounted on this desktop. */
  onRouteCookieFailure?: (callback: (failure: BrowserRouteCookieFailure) => void) => () => void
  sessionRecoverRouteCookies?: (args: {
    recoveryId: string
    profileId?: string
    sshTargetId?: string
  }) => Promise<boolean>
  /** Older clients can return null when the binding is unknown. */
  sessionClearCookiesForClientHost: (args: {
    pairingRevision: number
    environmentId: string
    profileId: string
  }) => Promise<boolean | 'not-applicable' | null>
  /** The jar this SSH host's pages of one profile use on this computer. */
  sessionClearCookiesForSshHost: (args: {
    sshTargetId: string
    profileId: string
  }) => Promise<boolean>
  /** `{ source }` for a jar on this desktop; null when a paired server's jar is the server's own. */
  sessionCookieRefreshSource: (
    target: BrowserCookieRefreshTarget
  ) => Promise<{ source: BrowserCookieRefreshSource | null } | null>
  /** Null when a paired server's jar is the server's own. */
  sessionRefreshCookies: (
    target: BrowserCookieRefreshTarget & BrowserCookieRefreshOptions
  ) => Promise<BrowserCookieImportResult | null>
}
