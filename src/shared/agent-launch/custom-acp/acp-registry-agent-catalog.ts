// The ACP Registry as a host lists it: every agent, and whether this host can install it.

import type { ManagedRuntimeOperation } from '../installation/managed-runtime-install'
import {
  CUSTOM_ACP_AGENT_ID_PREFIX,
  CUSTOM_ACP_AGENT_LIMITS,
  isCustomAcpAgentId,
  isValidCustomAcpEnvName,
  type CustomAcpAgentId
} from './custom-acp-agent'

// The host answers acpRegistry.list/install/remove and customAcpAgent.check/signIn.
export const ACP_REGISTRY_CATALOG_RUNTIME_CAPABILITY = 'acp-registry.catalog.v1' as const

/** `installable`: a build for this host Orca unpacks. `unsupported-build`: one in a form Orca can't
 *  unpack or run. `package-runner`: only an npx/uvx package, which Orca doesn't run for you.
 *  `no-build`: nothing for this host's platform. */
export type AcpRegistryHostSupport =
  | 'installable'
  | 'unsupported-build'
  | 'package-runner'
  | 'no-build'

export type AcpRegistryCatalogAgent = {
  id: string
  name: string
  version: string
  description?: string
  repository?: string
  website?: string
  authors?: string[]
  license?: string
  /** Registry build targets (e.g. `linux-x86_64`), then `npx`/`uvx` for package listings. */
  platforms: string[]
  host: AcpRegistryHostSupport
  /** The custom ACP agent this host installed from the listing. */
  installed: { agent: CustomAcpAgentId; version: string } | null
  /** The latest install or removal; an ended one stays readable until the next starts. */
  operation: ManagedRuntimeOperation | null
}

export type AcpRegistryCatalog = {
  /** This host's registry build key, e.g. `darwin-aarch64`; null on a platform the registry has none for. */
  hostTarget: string | null
  agents: AcpRegistryCatalogAgent[]
  /** Why the registry couldn't be read; the list is then what the host last knew. */
  error?: string
}

export type AcpRegistryCatalogStatus =
  | 'installed'
  | 'update-available'
  | 'not-installed'
  | 'unavailable'

export function acpRegistryCatalogStatus(
  agent: Pick<AcpRegistryCatalogAgent, 'host' | 'installed' | 'version'>
): AcpRegistryCatalogStatus {
  if (agent.installed) {
    return agent.installed.version !== agent.version && agent.host === 'installable'
      ? 'update-available'
      : 'installed'
  }
  return agent.host === 'installable' ? 'not-installed' : 'unavailable'
}

/** The custom agent id an install of `registryId` saves under; null when it can't be one. */
export function acpRegistryCustomAgentId(registryId: string): CustomAcpAgentId | null {
  const id = `${CUSTOM_ACP_AGENT_ID_PREFIX}reg-${registryId}`
  return isCustomAcpAgentId(id) ? id : null
}

/** Whether a build's launch fits a custom agent's saved row, which drops one that doesn't. */
export function acpRegistryLaunchFits(
  args: readonly string[] = [],
  env: Readonly<Record<string, string>> = {}
): boolean {
  const entries = Object.entries(env)
  return (
    args.length <= CUSTOM_ACP_AGENT_LIMITS.args &&
    args.every((arg) => arg.length <= CUSTOM_ACP_AGENT_LIMITS.arg) &&
    entries.length <= CUSTOM_ACP_AGENT_LIMITS.envEntries &&
    entries.every(
      ([name, value]) =>
        isValidCustomAcpEnvName(name) && value.length <= CUSTOM_ACP_AGENT_LIMITS.envValue
    )
  )
}
