import { readMcpServerTomlOwnership } from '../toml/config-toml-mcp-servers'
import { preserveRuntimeConflictValues } from './codex-config-settings-preservation'
import { applyMeasuredRuntimeOwnedConfig } from './codex-config-runtime-owned-values'
import {
  guardSystemConfigForRuntimeMerge,
  prepareSystemConfigForFreshRuntimeMirror,
  prepareSystemConfigForRuntimeMirror
} from './codex-config-mirror-source'
import type { CodexSettingsPromotionPlan } from './config-settings-promotion'
import {
  deduplicateProjectTomlSections,
  getHookTrustTomlSectionKeys,
  getMcpServerTomlSectionName,
  getProjectTrustLevel,
  getRevocationTomlSectionHeaderKey,
  getTomlSectionHeaderKey,
  getTomlSections,
  createRuntimeOwnedTomlSectionSlotReader,
  definesCodexTuiBookkeepingOnlyAsTable,
  isCodexTuiBookkeepingTomlSection,
  isRuntimePreservedTomlSection,
  isRuntimeProjectTomlSection,
  joinTomlBlocks,
  stripRuntimeOwnedTomlSections,
  type TomlSection
} from '../toml/config-toml-runtime-owned-sections'
import type { ResolvedCodexHome } from '../../trust/identity/codex-trust-identity'

export type CodexConfigMirrorHomes = { system: ResolvedCodexHome; runtime: ResolvedCodexHome }

/** Ordinary settings and shared hook trust from ~/.codex plus the tables the managed home owns. */
export function mergeSystemCodexConfigIntoRuntime(
  runtimeConfig: string,
  systemConfig: string,
  homes: CodexConfigMirrorHomes,
  mirroredMcpServerNames: ReadonlySet<string> = new Set(),
  mirroredMcpServerRoot = false
): string {
  const systemSections = deduplicateProjectTomlSections(getTomlSections(systemConfig))
  // Another spelling in ~/.codex (a [tui] key or inline table) would define the table twice.
  const keepsTuiBookkeeping = definesCodexTuiBookkeepingOnlyAsTable(systemConfig)
  const runtimeSections = deduplicateProjectTomlSections(getTomlSections(runtimeConfig)).filter(
    (section) => keepsTuiBookkeeping || !isCodexTuiBookkeepingTomlSection(section)
  )
  const runtimeOwnedHeaders = new Set(
    runtimeSections
      .filter(
        (section) =>
          isRuntimeProjectTomlSection(section) || isCodexTuiBookkeepingTomlSection(section)
      )
      .map((section) => getTomlSectionHeaderKey(section))
  )
  const systemProjectSections = systemSections.filter((section) =>
    isRuntimeProjectTomlSection(section)
  )
  const systemUntrustedProjectHeaders = new Set(
    systemProjectSections
      .filter((section) => getProjectTrustLevel(section.block) === 'untrusted')
      .map((section) => getRevocationTomlSectionHeaderKey(section))
  )
  // Exact-cased re-grants must override legacy case-drifted revocations or each mirror reverts trust.
  const systemTrustedProjectHeaders = new Set(
    systemProjectSections
      .filter((section) => getProjectTrustLevel(section.block) === 'trusted')
      .map((section) => getTomlSectionHeaderKey(section))
  )
  const systemMcpServers = readMcpServerTomlOwnership(systemConfig)
  const carriedRuntimeSections = runtimeSections
    .filter((section) => {
      if (isRuntimePreservedTomlSection(section)) {
        return true
      }
      const mcpServerName = getMcpServerTomlSectionName(section)
      return (
        mcpServerName !== null &&
        !systemMcpServers.ownsRoot &&
        !mirroredMcpServerRoot &&
        !systemMcpServers.names.has(mcpServerName) &&
        !mirroredMcpServerNames.has(mcpServerName)
      )
    })
    // Explicit ~/.codex project revocations drop the runtime grant.
    .filter(
      (section) =>
        !isRuntimeProjectTomlSection(section) ||
        !systemUntrustedProjectHeaders.has(getRevocationTomlSectionHeaderKey(section)) ||
        systemTrustedProjectHeaders.has(getTomlSectionHeaderKey(section))
    )
  // Runtime-owned tables take their ~/.codex counterpart's place so the comments around them keep their order.
  const replacements = Map.groupBy(
    carriedRuntimeSections.filter(isRuntimePreservedTomlSection),
    createRuntimeOwnedTomlSectionSlotReader(homes.runtime)
  )
  const placed = new Set<TomlSection>()
  const mirrored = stripRuntimeOwnedTomlSections(
    systemConfig,
    runtimeOwnedHeaders,
    {
      systemHome: homes.system,
      runtimeHookTrustKeys: getHookTrustTomlSectionKeys(runtimeSections)
    },
    (slot) => {
      const section = replacements.get(slot)?.shift()
      if (section) {
        placed.add(section)
      }
      return section
    }
  )
  return joinTomlBlocks([
    mirrored,
    ...carriedRuntimeSections
      .filter((section) => !placed.has(section))
      .map((section) => section.block)
  ])
}

export function buildFreshRuntimeConfigFromSystem(
  rawSystemConfig: string,
  runtimeHomePath: string,
  realHomes: CodexConfigMirrorHomes,
  resourceLinkHome: ResolvedCodexHome | undefined,
  daemonGuarded: boolean
): {
  content: string
  mirroredMcpServerNames: ReadonlySet<string>
  mirroredMcpServerRoot: boolean
} {
  const content = applyMeasuredRuntimeOwnedConfig(
    prepareSystemConfigForFreshRuntimeMirror(rawSystemConfig, realHomes.system, resourceLinkHome),
    runtimeHomePath,
    null,
    daemonGuarded
  )
  const ownership = readMcpServerTomlOwnership(content)
  return {
    content,
    mirroredMcpServerNames: ownership.names,
    mirroredMcpServerRoot: ownership.ownsRoot
  }
}

export function buildMergedRuntimeConfigFromSystem(
  runtimeConfig: string,
  rawSystemConfig: string,
  runtimeHomePath: string,
  realHomes: CodexConfigMirrorHomes,
  resourceLinkHome: ResolvedCodexHome | undefined,
  daemonGuarded: boolean,
  promotionPlan: CodexSettingsPromotionPlan
): {
  content: string
  preservedConflictKeys: ReadonlySet<string>
  mirroredMcpServerNames: ReadonlySet<string>
  mirroredMcpServerRoot: boolean
} {
  const systemConfig = guardSystemConfigForRuntimeMerge(
    prepareSystemConfigForRuntimeMirror(rawSystemConfig, realHomes.system, resourceLinkHome),
    runtimeHomePath,
    daemonGuarded
  )
  const { names: mirroredMcpServerNames, ownsRoot: mirroredMcpServerRoot } =
    readMcpServerTomlOwnership(systemConfig)
  const preserved = preserveRuntimeConflictValues(
    mergeSystemCodexConfigIntoRuntime(
      runtimeConfig,
      systemConfig,
      realHomes,
      promotionPlan.mirroredMcpServers,
      promotionPlan.mirroredMcpServerRoot
    ),
    promotionPlan.runtimeValuesToPreserve
  )
  return {
    content: applyMeasuredRuntimeOwnedConfig(
      preserved.content,
      runtimeHomePath,
      runtimeConfig,
      daemonGuarded
    ),
    preservedConflictKeys: preserved.keys,
    mirroredMcpServerNames,
    mirroredMcpServerRoot
  }
}

export function buildLegacySharedRuntimeConfig(
  runtimeConfigBeforeMirror: string | null,
  rawSystemConfig: string,
  runtimeHomePath: string,
  realHomes: CodexConfigMirrorHomes,
  daemonGuarded: boolean,
  readMcpOwnership: () => [
    mirroredMcpServerNames: ReadonlySet<string>,
    mirroredMcpServerRoot: boolean
  ]
): string {
  return runtimeConfigBeforeMirror !== null
    ? mergeSystemCodexConfigIntoRuntime(
        runtimeConfigBeforeMirror,
        guardSystemConfigForRuntimeMerge(
          prepareSystemConfigForRuntimeMirror(rawSystemConfig, realHomes.system, realHomes.runtime),
          runtimeHomePath,
          daemonGuarded
        ),
        realHomes,
        ...readMcpOwnership()
      )
    : prepareSystemConfigForFreshRuntimeMirror(rawSystemConfig, realHomes.system, realHomes.runtime)
}
