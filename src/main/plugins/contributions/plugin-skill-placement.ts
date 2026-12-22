// Places plugin skills with Skill Sharing's installer, whose receipts record what Orca owns, and
// removes the ones no enabled plugin adds any more. Only a receipt that records
// PLUGIN_SKILL_INSTALLER marks a plugin's skill: any archive may pick an `orca-plugin_` package id.
import { createHash, randomUUID } from 'node:crypto'
import { lstat, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { SKILL_INSTALL_PROVIDERS } from '../../../shared/skills/installation/skill-install-providers'
import type { SkillInstallResult } from '../../../shared/skills/installation/skill-install-contract'
import type { SkillPackageManifestV1 } from '../../../shared/skills/packages/skill-package-manifest'
import { PLUGIN_SKILL_SHARED_PROVIDER } from '../../../shared/plugins/contributions/plugin-skill-contribution'
import { createSkillPackageArchive } from '../../skills/package-archive/skill-package-creation'
import { isOsMetadataSkillEntryName } from '../../skills/package-archive/skill-package-identity'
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

const PACKAGE_PREFIX = 'orca-plugin_'
/** The `installedBy` a plugin skill's receipt records. */
export const PLUGIN_SKILL_INSTALLER = 'orca-plugin'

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
  /** The sha256 of each file the approval check read, keyed by its lowercased path in the skill. */
  reviewedFiles: ReadonlyMap<string, string>
}

/** The files of `fileDigests` (a verified plugin's, keyed by plugin path) under `skillPath`. */
export function reviewedSkillFiles(
  fileDigests: ReadonlyMap<string, string>,
  skillPath: string
): Map<string, string> {
  const prefix = `${skillPath.toLowerCase()}/`
  const files = new Map<string, string>()
  for (const [path, digest] of fileDigests) {
    const lowered = path.toLowerCase()
    if (lowered.startsWith(prefix)) {
      files.set(lowered.slice(prefix.length), digest)
    }
  }
  return files
}

// Why compare: the folder is read again to package it, after the approval check; only the bytes
// that check read may be placed. Skill Sharing leaves OS metadata files out of a package.
function packagesReviewedFiles(
  manifest: SkillPackageManifestV1,
  reviewed: ReadonlyMap<string, string>
): boolean {
  const expected = [...reviewed.keys()].filter(
    (path) => !isOsMetadataSkillEntryName(path.split('/').at(-1) ?? path)
  )
  return (
    manifest.files.length === expected.length &&
    manifest.files.every((file) => reviewed.get(file.path.toLowerCase()) === file.sha256)
  )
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

/** A partial install or removal: the canonical copy changed, but some agent's folder did not. */
function reportIncompletePlacements(
  outcome: SkillInstallResult,
  name: string,
  pluginKey: string | undefined,
  result: PluginSkillPlacementResult
): void {
  for (const placement of outcome.placements) {
    const reason = `${placement.provider}: ${placement.failure?.code ?? placement.errorCategory ?? placement.status}`
    if (placement.status === 'skipped') {
      result.conflicts.push({ ...(pluginKey ? { pluginKey } : {}), name, reason })
    } else if (placement.status === 'failed') {
      result.errors.push(`${name}: ${reason}`)
    }
  }
}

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
  if (
    receipt
      ? receipt.packageId !== packageId || receipt.installedBy !== PLUGIN_SKILL_INSTALLER
      : exists
  ) {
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
    if (!packagesReviewedFiles(created.manifest, skill.reviewedFiles)) {
      result.errors.push(`${skill.name}: its files changed since they were reviewed`)
      return
    }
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
      // Why again under the installer's lock: another install may take the name after the check above.
      requiredReceiptPackageId: packageId,
      installedBy: PLUGIN_SKILL_INSTALLER,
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
    } else {
      if (installed.status !== 'unchanged') {
        result.placed.push(skill.name)
      }
      reportIncompletePlacements(installed, skill.name, skill.pluginKey, result)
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
      receipt?.installedBy !== PLUGIN_SKILL_INSTALLER ||
      receipt.wslDistro !== undefined ||
      keptPackages.has(receipt.packageId) ||
      wanted.has(`${receipt.packageId}\0${install.name}`)
    ) {
      continue
    }
    context.signal?.throwIfAborted()
    // Why per skill: one that can't be removed must not keep the others from syncing.
    try {
      const removed = await removeLocalSharedSkill({
        operationId: randomUUID(),
        canonicalPath,
        stateDirectory,
        allowedProviderRoots,
        // Why: another install may take the name between the receipt read above and the lock.
        expectedReceiptPackageId: receipt.packageId,
        expectedReceiptInstalledBy: PLUGIN_SKILL_INSTALLER
      })
      if (removed.status === 'conflict') {
        result.conflicts.push({ name: install.name, reason: describe(removed) })
      } else if (removed.status === 'failed') {
        result.errors.push(`${install.name}: ${describe(removed)}`)
      } else {
        result.removed.push(install.name)
        reportIncompletePlacements(removed, install.name, undefined, result)
      }
    } catch (error) {
      result.errors.push(`${install.name}: ${String(error)}`)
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
