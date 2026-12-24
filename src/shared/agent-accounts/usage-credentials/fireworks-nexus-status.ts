export type FireworksNexusHarnessStatus = {
  /** Nexus harness id: claude, codex, pi, opencode, ... */
  id: string
  /** True when Nexus currently routes this harness through Fireworks. */
  enabled: boolean
  /** True when the harness CLI was detected on the host. */
  installed: boolean
}

export type FireworksNexusCreditStanding = {
  status: 'available' | 'depleted' | 'unavailable' | 'unconfirmed'
  limit: 'monthly' | 'session'
  label: string
  billingUrl?: string
}

export type FireworksNexusStatus = {
  /** False when the `nexus` CLI is not on the host's login-shell PATH. */
  cliAvailable: boolean
  signedIn: boolean
  email: string | null
  accountId: string | null
  /** ISO 8601 timestamp when the stored Nexus key expires, when Nexus reports one. */
  keyExpiresAt: string | null
  harnesses: FireworksNexusHarnessStatus[]
  creditStanding: FireworksNexusCreditStanding | null
  error: string | null
  /** Web client or older host: Nexus details are only readable on the computer running Orca. */
  detailsUnavailable?: boolean
}
