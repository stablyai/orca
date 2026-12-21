import type { SecretAtRestProtection } from '../../secure-storage/secret-at-rest-protection'

export type XiaomiMimoCredentialsStatus = {
  configured: boolean
  cookieConfigured: boolean
  /** How the stored credential sits on disk, so Settings can warn when it is unsealed. */
  cookieProtection: SecretAtRestProtection | null
  /** False on a host without the desktop's cookie jar (orcad); older hosts omit it. */
  sessionCookieSupported?: boolean
  /** Set when the saved file cannot be used here; 'sealed-elsewhere' means the other Orca app
   *  on that machine (desktop vs orcad) saved it. */
  cookieUnreadable?: 'sealed-elsewhere' | 'unreadable'
}
