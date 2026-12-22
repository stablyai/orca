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
import type { ResolvedCodexHome } from '../../trust/identity/codex-trust-identity'

export type CodexConfigMirrorHomes = { system: ResolvedCodexHome; runtime: ResolvedCodexHome }

export type MirroredCodexConfig = {
  content: string
  /** The folders ~/.codex refuses, whose entries were copied into `content`. */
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

/** Ordinary settings and shared hook trust from ~/.codex plus the tables the managed home owns. */
export function mergeSystemCodexConfigIntoRuntime(
  runtimeConfig: string,
  systemConfig: string,
  homes: CodexConfigMirrorHomes,
  mirroredMcpServerNames: ReadonlySet<string> = new Set(),
  mirroredMcpServerRoot = false,
  previouslyMirroredRefusals: ReadonlySet<string> | null = new Set()
): MirroredCodexConfig {
  const systemSections = deduplicateProjectTomlSections(getTomlSections(systemConfig))
  const systemProjectSections = systemSections.filter((section) =>
    isRuntimeProjectTomlSection(section)
  )
  // Exact-cased re-grants must override legacy case-drifted revocations or each mirror reverts trust.
  const systemTrustedProjectHeaders = new Set(
    systemProjectSections
      .filter((section) => getProjectTrustLevel(section.block) === 'trusted')
      .map((section) => getTomlSectionHeaderKey(section))
  )
  // ~/.codex lifts only the refusals copied from it; the runtime's own stay the user's decision.
  // Older mirrors left no record, so for one pass a folder ~/.codex trusts counts as copied.
  const isCopiedRefusal = (section: TomlSection): boolean =>
    previouslyMirroredRefusals?.size !== 0 &&
    isRuntimeProjectTomlSection(section) &&
    (previouslyMirroredRefusals
      ? previouslyMirroredRefusals.has(getRevocationTomlSectionHeaderKey(section))
      : systemTrustedProjectHeaders.has(getTomlSectionHeaderKey(section))) &&
    getProjectTrustLevel(section.block) === 'untrusted'
  // Another spelling in ~/.codex (a [tui] key or inline table) would define the table twice.
  const keepsTuiBookkeeping = definesCodexTuiBookkeepingOnlyAsTable(systemConfig)
  const runtimeSections = deduplicateProjectTomlSections(getTomlSections(runtimeConfig)).filter(
    (section) =>
      (keepsTuiBookkeeping || !isCodexTuiBookkeepingTomlSection(section)) &&
      !isCopiedRefusal(section)
  )
  const runtimeOwnedHeaders = new Set(
    runtimeSections
      .filter(
        (section) =>
          isRuntimeProjectTomlSection(section) || isCodexTuiBookkeepingTomlSection(section)
      )
      .map((section) => getTomlSectionHeaderKey(section))
  )
  const systemUntrustedProjectHeaders = getRefusedProjectKeys(systemProjectSections)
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
  return { content, mirroredRefusals: systemUntrustedProjectHeaders }
}
