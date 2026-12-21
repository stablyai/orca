import { OrcaAdapterError } from './types'

/**
 * Orca connectors that route through Orca Cloud (connector-cloud) and require
 * an Orca sign-in (per stablyai/orca docs/site/content/docs/bots/connectors.mdx).
 * Quibo forbids all of these; external ingress goes through quibo-engine instead.
 */
export const ORCA_CLOUD_CONNECTORS = [
  'slack',
  'discord',
  'github',
  'linear',
  'webhooks',
  'connector-cloud'
] as const

export const ORCA_DIRECT_CONNECTORS = [
  'telegram',
  'feishu',
  'lark',
  'imessage',
  'google'
] as const

const FORBIDDEN_SET = new Set<string>(ORCA_CLOUD_CONNECTORS)

export type OrcaProfileCloudStatus = {
  readonly profileId: string
  readonly orcaCloudSignedIn: boolean
  readonly enabledConnectors: readonly string[]
  readonly mobileCloudRelayEnabled?: boolean
}

export function assertNoOrcaCloud(status: OrcaProfileCloudStatus): void {
  if (status.orcaCloudSignedIn) {
    throw new OrcaAdapterError(
      'ORCA_CLOUD_FORBIDDEN',
      `Orca profile "${status.profileId}" is signed in to Orca Cloud. Sign out: Quibo forbids Orca Cloud.`
    )
  }

  if (status.mobileCloudRelayEnabled) {
    throw new OrcaAdapterError(
      'ORCA_CLOUD_FORBIDDEN',
      `Orca profile "${status.profileId}" has mobile cloud relay enabled. Use direct Tailscale instead.`
    )
  }

  const forbidden = status.enabledConnectors.filter((c) => FORBIDDEN_SET.has(c.trim().toLowerCase()))
  if (forbidden.length > 0) {
    throw new OrcaAdapterError(
      'ORCA_CLOUD_FORBIDDEN',
      `Orca profile "${status.profileId}" has forbidden Orca Cloud connector(s) enabled: ${forbidden.join(', ')}. Route external ingress through quibo-engine instead.`
    )
  }
}
