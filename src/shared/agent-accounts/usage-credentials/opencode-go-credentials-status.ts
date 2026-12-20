import type { SecretAtRestProtection } from '../../secure-storage/secret-at-rest-protection'

export type OpenCodeGoCredentialsStatus = {
  /** True when an OpenCode Go API key is saved in Orca on this host. */
  apiKeyConfigured: boolean
  /** How the saved key sits on disk, so Settings can show actual protection instead of a generic saved state. */
  apiKeyProtection: SecretAtRestProtection | null
  /** True only when the saved envelope was OS-sealed at save time (recorded provenance); never derived from the backend live now. */
  apiKeyOsSealed: boolean
  /** Whether the active backend can seal under a trusted OS keychain right now, independent of how the saved key was sealed. */
  apiKeyCurrentBackendOsSealed?: boolean
}
