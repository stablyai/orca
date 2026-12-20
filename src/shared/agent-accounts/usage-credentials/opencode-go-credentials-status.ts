import type { SecretAtRestProtection } from '../../secure-storage/secret-at-rest-protection'

export type OpenCodeGoCredentialsStatus = {
  /** True when an OpenCode Go API key is saved in Orca on this host. */
  apiKeyConfigured: boolean
  /** How the saved key sits on disk, so Settings can show actual protection instead of a generic saved state. */
  apiKeyProtection: SecretAtRestProtection | null
  /** True only when the saved bytes are sealed AND the active backend is a trusted OS keychain right now. */
  apiKeyOsSealed: boolean
}
