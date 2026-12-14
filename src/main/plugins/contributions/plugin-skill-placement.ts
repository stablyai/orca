// Places plugin skills with Skill Sharing's installer, whose receipts record what Orca owns, and
// removes the ones no enabled plugin adds any more.
import { createHash, randomUUID } from 'node:crypto'
import { lstat, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { SKILL_INSTALL_PROVIDERS } from '../../../shared/skills/installation/skill-install-providers'
import type { SkillInstallResult } from '../../../shared/skills/installation/skill-install-contract'
import { PLUGIN_SKILL_SHARED_PROVIDER } from '../../../shared/plugins/contributions/plugin-skill-contribution'
import { createSkillPackageArchive } from '../../skills/package-archive/skill-package-creation'
import { installSharedSkill } from '../../skills/install/skill-installation'
import { canonicalRoot } from '../../skills/install/skill-install-paths'
import { removeLocalSharedSkill } from '../../skills/managed-remove/skill-remove-transaction'
import {
  resolveSkillProviderDestinations,
  type SkillProviderRootOverrides
} from '../../skills/providers/skill-provider-destinations'
import {
  listManagedSkillInstalls,
  readSkillInstallReceipt
} from '../../skills/transaction-state/skill-install-provenance'
import type { PluginSkill } from '../artifacts/plugin-skill-folder'

// Why a prefix: receipts name their package, so this marks the skills a plugin placed.
const PACKAGE_PREFIX = 'orca-plugin_'

/** The Skill Sharing package id of a plugin's skills, unique per plugin. */
export function pluginSkillPackageId(pluginKey: string): string {
  const readable = `${PACKAGE_PREFIX}${pluginKey.replaceAll('.', '_')}`
  return readable.length <= 128
    ? readable
    : `${PACKAGE_PREFIX}${createHash('sha256').update(pluginKey).digest('hex')}`
}

export type PluginSkillPlacement = PluginSkill & {
  pluginKey: string
  /** Changes whenever the reviewed bytes may have, so an update replaces the placed copy. */
  contentIdentity: string
}

export type PluginSkillPlacementContext = {
  homeDirectory: string
  /** Orca's user data folder; receipts live in its `skill-installs`. */
  orcaStateDirectory: string
  destinationIdentity: string
  hostIdentity: string
  detectedProviders: readonly string[]
  providerRootOverrides?: SkillProviderRootOverrides
  signal?: AbortSignal
}

export type PluginSkillPlacementResult = {
  placed: string[]
  removed: string[]
  /** Skills left alone because a skill Orca did not place, or changed since, holds the name. */
  conflicts: { pluginKey?: string; name: string; reason: string }[]
  errors: string[]
}

const describe = (result: SkillInstallResult): string =>
  result.conflict?.kind ?? result.failure?.code ?? result.errorCategory ?? result.status

function placementProviders(skill: PluginSkill, detected: readonly string[]): string[] {
  const wanted: readonly string[] | undefined = skill.providers
  return wanted
    ? detected.filter(
        (provider) => provider !== PLUGIN_SKILL_SHARED_PROVIDER && wanted.includes(provider)
      )
    : [...detected]
}

async function placeSkill(
  skill: PluginSkillPlacement,
  context: PluginSkillPlacementContext,
  result: PluginSkillPlacementResult
): Promise<void> {
  const stateDirectory = join(context.orcaStateDirectory, 'skill-installs')
  const canonicalPath = join(canonicalRoot({ scope: 'global', ...context }), skill.name)
  const packageId = pluginSkillPackageId(skill.pluginKey)
  const receipt = await readSkillInstallReceipt(stateDirectory, canonicalPath)
  const exists = (await lstat(canonicalPath).catch(() => null)) !== null
  // Why before the installer: it adopts an identical unowned copy, and would then remove it.
  if (receipt ? receipt.packageId !== packageId : exists) {
    const reason = receipt ? 'another source installed it' : 'a skill Orca did not place'
    result.conflicts.push({ pluginKey: skill.pluginKey, name: skill.name, reason })
    return
  }
  const workDirectory = await mkdtemp(join(tmpdir(), 'orca-plugin-skill-'))
  try {
    const versionId = createHash('sha256')
      .update(`${skill.contentIdentity}\0${skill.path}`)
      .digest('hex')
      .slice(0, 32)
    const created = await createSkillPackageArchive({
      sourceDirectory: skill.directory,
      archivePath: join(workDirectory, 'skill.tar.gz'),
      packageId,
      versionId
    })
    const installed = await installSharedSkill({
      operationId: randomUUID(),
      archivePath: created.archivePath,
      scope: 'global',
      homeDirectory: context.homeDirectory,
      orcaStateDirectory: context.orcaStateDirectory,
      detectedProviders: placementProviders(skill, context.detectedProviders),
      providerRootOverrides: context.providerRootOverrides,
      destinationIdentity: context.destinationIdentity,
      hostIdentity: context.hostIdentity,
      expectedPackageDigest: created.manifest.packageDigest,
      expectedPackageId: packageId,
      expectedVersionId: versionId,
      conflictResolution: 'replace-unmodified',
      signal: context.signal
    })
    if (installed.status === 'conflict') {
      result.conflicts.push({
        pluginKey: skill.pluginKey,
        name: skill.name,
        reason: describe(installed)
      })
    } else if (installed.status === 'failed' || installed.status === 'cancelled') {
      result.errors.push(`${skill.name}: ${describe(installed)}`)
    } else if (installed.status !== 'unchanged') {
      result.placed.push(skill.name)
    }
  } finally {
    await rm(workDirectory, { recursive: true, force: true })
  }
}

/**
 * Makes the host's plugin-placed skills exactly `skills`. `kept` holds plugin keys whose skills
 * stay as they are (an update waiting for approval). A skill without a plugin's receipt is never
 * replaced or removed, and one changed since Orca placed it is left as a conflict.
 */
export async function placePluginSkills(
  skills: readonly PluginSkillPlacement[],
  context: PluginSkillPlacementContext,
  kept: ReadonlySet<string> = new Set()
): Promise<PluginSkillPlacementResult> {
  const result: PluginSkillPlacementResult = { placed: [], removed: [], conflicts: [], errors: [] }
  const stateDirectory = join(context.orcaStateDirectory, 'skill-installs')
  const root = canonicalRoot({ scope: 'global', ...context })
  const keptPackages = new Set([...kept].map(pluginSkillPackageId))
  const wanted = new Set(
    skills.map((skill) => `${pluginSkillPackageId(skill.pluginKey)}\0${skill.name}`)
  )
  const allowedProviderRoots = resolveSkillProviderDestinations({
    scope: 'global',
    homeDirectory: context.homeDirectory,
    detectedProviders: SKILL_INSTALL_PROVIDERS.map((provider) => provider.id),
    providerRootOverrides: context.providerRootOverrides
  }).map((destination) => destination.rootPath)
  for (const install of await listManagedSkillInstalls(stateDirectory)) {
    const canonicalPath = join(root, install.name)
    const receipt = await readSkillInstallReceipt(stateDirectory, canonicalPath)
    if (
      !receipt?.packageId.startsWith(PACKAGE_PREFIX) ||
      receipt.wslDistro !== undefined ||
      keptPackages.has(receipt.packageId) ||
      wanted.has(`${receipt.packageId}\0${install.name}`)
    ) {
      continue
    }
    context.signal?.throwIfAborted()
    const removed = await removeLocalSharedSkill({
      operationId: randomUUID(),
      canonicalPath,
      stateDirectory,
      allowedProviderRoots
    })
    if (removed.status === 'conflict') {
      result.conflicts.push({ name: install.name, reason: describe(removed) })
    } else if (removed.status === 'failed') {
      result.errors.push(`${install.name}: ${describe(removed)}`)
    } else {
      result.removed.push(install.name)
    }
  }
  for (const skill of skills) {
    context.signal?.throwIfAborted()
    try {
      await placeSkill(skill, context, result)
    } catch (error) {
      result.errors.push(`${skill.name}: ${String(error)}`)
    }
  }
  return result
}
