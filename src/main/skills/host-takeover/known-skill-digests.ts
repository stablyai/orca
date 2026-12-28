import { SKILL_INSTALL_KNOWN_DIGESTS_CAPABILITY } from '#shared/skills/capabilities/skill-install-capability'
import type { RuntimeCapability } from '#shared/remote-runtime/protocol/protocol-version'
import { getRuntimeEnvironmentRegistryRoot } from '../../runtime/environments/catalog/runtime-environment-registry-root'
import { getSkillRuntimeCapabilities } from '../runtime-transfer/skill-runtime-capability'
import { heldReceiptsForHost, type HostSkillSelection } from './wsl-host-skill-takeover'
import type { HeldSkillReceipt } from './held-skill-receipts'

type KnownSkills = { knownDigests?: string[]; providers?: string[] }

function knownDigests(
  held: readonly HeldSkillReceipt[],
  capabilities: readonly RuntimeCapability[]
): Pick<KnownSkills, 'knownDigests'> {
  // Strict older hosts reject the field; they keep asking about the conflict.
  return held.length > 0 && capabilities.includes(SKILL_INSTALL_KNOWN_DIGESTS_CAPABILITY)
    ? { knownDigests: [...new Set(held.map(({ receipt }) => receipt.packageDigest))] }
    : {}
}

/** What Windows installed there, so the WSL host can tell untouched files from someone's own. */
export async function withKnownSkillDigests<T extends object>(
  selection: HostSkillSelection,
  request: T
): Promise<T & Pick<KnownSkills, 'knownDigests'>> {
  const held = await heldReceiptsForHost(selection)
  if (held.length === 0) {
    return request
  }
  const capabilities = await getSkillRuntimeCapabilities(
    getRuntimeEnvironmentRegistryRoot(),
    selection.environmentId
  )
  return { ...request, ...knownDigests(held, capabilities) }
}

/** Also keeps the agents all the skills are linked into, or the host would never manage those links. */
export async function takingOverSkills<T extends { providers?: string[] }>(
  selection: HostSkillSelection,
  request: T,
  capabilities: readonly RuntimeCapability[]
): Promise<T & KnownSkills> {
  const held = await heldReceiptsForHost(selection)
  const linked = selection.names.map(
    (name) =>
      new Set(
        held
          .find((entry) => entry.name === name)
          ?.receipt.placements.filter(
            ({ topology, status }) =>
              topology === 'provider-alias' && (status === 'installed' || status === 'unchanged')
          )
          .map(({ provider }) => provider)
      )
  )
  const everywhere = [...(linked[0] ?? [])].filter((provider) =>
    linked.every((providers) => providers.has(provider))
  )
  return {
    ...request,
    ...knownDigests(held, capabilities),
    ...(request.providers ? { providers: [...new Set([...request.providers, ...everywhere])] } : {})
  }
}
