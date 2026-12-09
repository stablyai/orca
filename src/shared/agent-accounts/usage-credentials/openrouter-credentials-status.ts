import type { SecretAtRestProtection } from '../../secure-storage/secret-at-rest-protection'

export type OpenRouterCredentialsStatus = {
  /** True when an OpenRouter API key is saved in Orca on this host. */
  apiKeyConfigured: boolean
  /** True when OPENROUTER_API_KEY is present in the host environment as a fallback. */
  envKeyConfigured: boolean
  /** How the saved key sits on disk, so Settings can warn when unsealed. */
  apiKeyProtection: SecretAtRestProtection | null
  /** Set when the saved file cannot be opened here; 'sealed-elsewhere' means desktop vs orcad mismatch. */
  apiKeyUnreadable?: 'sealed-elsewhere' | 'unreadable'
  /** True when host details could not be read from an older host. */
  detailsUnavailable?: boolean
}
