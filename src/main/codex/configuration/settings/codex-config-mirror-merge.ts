import { readMcpServerTomlOwnership } from '../toml/config-toml-mcp-servers'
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
import { carryToolApprovals } from './codex-config-tool-approvals'
import type { ResolvedCodexHome } from '../../trust/identity/codex-trust-identity'

export type CodexConfigMirrorHomes = { system: ResolvedCodexHome; runtime: ResolvedCodexHome }

export type MirroredCodexConfig = {
  content: string
  /** Refusals in `content` that came only from ~/.codex, not the runtime's own. */
  mirroredRefusals: ReadonlySet<string>
}

export function getRefusedProjectKeys(
  projectSections: readonly TomlSection[]
): ReadonlySet<string> {
  return new Set(
    projectSections
      .filter((section) => getProjectTrustLevel(section.block) === 'untrusted')
      .map((section) => getRevocationTomlSectionHeaderKey(section))
  )
}

function refusesOneOf(section: TomlSection, projectKeys: ReadonlySet<string>): boolean {
  return (
    projectKeys.size > 0 &&
    isRuntimeProjectTomlSection(section) &&
    projectKeys.has(getRevocationTomlSectionHeaderKey(section)) &&
    getProjectTrustLevel(section.block) === 'untrusted'
  )
}

/** Ordinary settings and shared hook trust from ~/.codex plus the tables the managed home owns. */
export function mergeSystemCodexConfigIntoRuntime(
  runtimeConfig: string,
  systemConfig: string,
  homes: CodexConfigMirrorHomes,
  mirroredMcpServerNames: ReadonlySet<string> = new Set(),
  mirroredMcpServerRoot = false,
  previouslyMirroredRefusals: ReadonlySet<string> = new Set(),
  previouslyMirroredToolApprovals?: ReadonlySet<string> | null
): MirroredCodexConfig {
  const systemSections = deduplicateProjectTomlSections(getTomlSections(systemConfig))
  // Another spelling in ~/.codex (a [tui] key or inline table) would define the table twice.
  const keepsTuiBookkeeping = definesCodexTuiBookkeepingOnlyAsTable(systemConfig)
  const runtimeSections = deduplicateProjectTomlSections(getTomlSections(runtimeConfig)).filter(
    (section) =>
      (keepsTuiBookkeeping || !isCodexTuiBookkeepingTomlSection(section)) &&
      // ~/.codex lifts only the refusals copied from it; the runtime's own stay the user's decision.
      !refusesOneOf(section, previouslyMirroredRefusals)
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
  const systemUntrustedProjectHeaders = getRefusedProjectKeys(systemProjectSections)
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
  const content = joinTomlBlocks([
    mirrored,
    ...carriedRuntimeSections
      .filter((section) => !placed.has(section))
      .map((section) => section.block)
  ])
  const mirroredRefusals = new Set(systemUntrustedProjectHeaders)
  for (const section of runtimeSections) {
    if (refusesOneOf(section, systemUntrustedProjectHeaders)) {
      mirroredRefusals.delete(getRevocationTomlSectionHeaderKey(section))
    }
  }
  return {
    content: carryToolApprovals(
      content,
      runtimeConfig,
      systemConfig,
      previouslyMirroredToolApprovals
    ),
    mirroredRefusals
  }
}
