import { dirname } from 'node:path'
import { z } from 'zod'
import { toWindowsWslPath } from '#shared/file-access/wsl-paths'
import { lazyZodSchema } from '#shared/schema/lazy-zod-schema'
import { errorMessage } from '#shared/errors/error-message'
import { SKILL_INSTALL_KNOWN_DIGESTS_CAPABILITY } from '#shared/skills/capabilities/skill-install-capability'
import type { RuntimeCapability } from '#shared/remote-runtime/protocol/protocol-version'
import { getRuntimeEnvironmentRegistryRoot } from '../../runtime/environments/catalog/runtime-environment-registry-root'
import { WslSkillInstallFilesystem } from '../filesystem/skill-wsl-install-filesystem'
import { getSkillRuntimeCapabilities } from '../runtime-transfer/skill-runtime-capability'
import {
  callWslHost,
  heldReceiptsForHost,
  type HostSkillSelection
} from './wsl-host-skill-takeover'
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

const agentFoldersSchema = lazyZodSchema(() =>
  z.object({
    sources: z.array(
      z.object({
        path: z.string(),
        sourceKind: z.string(),
        owner: z.string().nullish(),
        readers: z.string().optional()
      })
    )
  })
)

/** The folders the host would link into now; an agent's home can have moved since Windows' install. */
async function currentAgentFolders(
  environmentId: string,
  distro: string
): Promise<{ provider: string; folder: string }[]> {
  const { sources } = agentFoldersSchema.parse(
    await callWslHost(environmentId, true)('skills.discover', { sourceKinds: ['home'] })
  )
  // `borrowers`: the default folder of an agent whose own home is elsewhere.
  return sources.flatMap(({ path, sourceKind, owner, readers }) =>
    sourceKind === 'home' && owner && readers !== 'borrowers'
      ? [{ provider: owner, folder: toWindowsWslPath(path, distro) }]
      : []
  )
}

/** Agents whose link from Windows' install is still in their current folder, by skill name. */
async function linkedProviders(
  environmentId: string,
  held: readonly HeldSkillReceipt[]
): Promise<Map<string, Set<string>>> {
  const links = held.flatMap(({ name, receipt }) =>
    receipt.placements
      .filter(
        ({ topology, status }) =>
          topology === 'provider-alias' && (status === 'installed' || status === 'unchanged')
      )
      .map(({ provider, path }) => ({ name, provider, path, target: receipt.canonicalPath }))
  )
  const linked = new Map<string, Set<string>>()
  if (links.length === 0) {
    return linked
  }
  const { distro } = held[0]
  const current = await currentAgentFolders(environmentId, distro)
  const paths = [
    ...new Set([
      ...links.flatMap(({ path, target }) => [path, dirname(path), target]),
      ...current.map(({ folder }) => folder)
    ])
  ]
  const found = await new WslSkillInstallFilesystem(
    distro,
    paths.map((path) => dirname(path))
  ).inspectPaths(paths)
  for (const { name, provider, path, target } of links) {
    const link = found.get(path)
    const folder = found.get(dirname(path))?.realpath
    if (
      folder &&
      current.some(
        (own) => own.provider === provider && found.get(own.folder)?.realpath === folder
      ) &&
      link?.kind === 'symlink' &&
      link.realpath &&
      link.realpath === found.get(target)?.realpath
    ) {
      linked.set(name, (linked.get(name) ?? new Set()).add(provider))
    }
  }
  return linked
}

/** Also keeps the agents all the skills are still linked into, or the host would never manage those links. */
export async function takingOverSkills<T extends { providers?: string[] }>(
  selection: HostSkillSelection,
  request: T,
  capabilities: readonly RuntimeCapability[]
): Promise<T & KnownSkills> {
  const held = await heldReceiptsForHost(selection)
  const taken = { ...request, ...knownDigests(held, capabilities) }
  if (!request.providers || held.length === 0) {
    return taken
  }
  // In doubt add none: an unchecked agent must not get a new link.
  const linked = await linkedProviders(selection.environmentId, held).catch((error: unknown) => {
    console.warn('[skills] could not look for old agent links:', errorMessage(error))
    return new Map<string, Set<string>>()
  })
  const [first, ...others] = selection.names.map((name) => linked.get(name) ?? new Set<string>())
  const everywhere = [...(first ?? [])].filter((provider) =>
    others.every((providers) => providers.has(provider))
  )
  return { ...taken, providers: [...new Set([...request.providers, ...everywhere])] }
}
