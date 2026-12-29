import { stripCodexDaemonOverride } from '../shared-server/codex-daemon-socket-path-guard'
import { stripCodexManagedAuthStore } from './config-toml-managed-auth-store'
import { stripCodexSharedSqliteHome } from './config-toml-shared-sqlite-home'
import {
  createTomlLineScanState,
  getTomlTableHeader,
  isTomlStructuralLine,
  updateTomlLineScanState
} from './config-toml-line-scan'
import {
  parseTomlKeyPath,
  parseTomlTableHeaderPath,
  type ParsedTomlTableHeaderPath
} from './config-toml-key-path'
import { findProjectTrustLevelEntries } from '../../trust/toml/config-toml-project-trust-level'
import { CODEX_HOOK_TRUST_KEY, isTomlContentLine } from './config-toml-syntax'
import '../../trust/toml/config-toml-trust'
import {
  codexTrustSourcePathsEqual as codexHookSourcePathsEqual,
  getResolvedHomeCodexHookSourcePath,
  normalizeCodexTrustProjectPath as normalizeCodexProjectPathForLookup,
  normalizeCodexTrustProjectRevocationPath as normalizeCodexProjectPathForRevocationLookup,
  type ResolvedCodexHome
} from '../../trust/identity/codex-trust-identity'

export type TomlSection = {
  header: string
  block: string
  /** The block without the comment and blank lines before the next header. */
  body: string
  trailingTrivia: string
  start: number
  table: ParsedTomlTableHeaderPath | null
}

export type SharedHookTrustCarry = {
  systemHome: ResolvedCodexHome
  /** Decoded hook-trust keys the runtime config already holds. */
  runtimeHookTrustKeys: ReadonlySet<string>
}

/** Dropped runtime-owned tables keep their trailing comments and may take a runtime replacement. */
export function stripRuntimeOwnedTomlSections(
  config: string,
  runtimeOwnedHeaders = new Set<string>(),
  sharedHookTrust?: SharedHookTrustCarry,
  takeRuntimeSection?: (slot: string) => TomlSection | undefined
): string {
  const lines = config.split('\n')
  const sourceSections = getTomlSections(config)
  const sections = deduplicateProjectTomlSections(sourceSections)
  const firstSectionIndex = sourceSections[0]?.start ?? -1
  const preamble = firstSectionIndex === -1 ? config : lines.slice(0, firstSectionIndex).join('\n')
  const carriedHookTrustKeys = new Set(sharedHookTrust?.runtimeHookTrustKeys)
  const getSlot =
    sharedHookTrust && createRuntimeOwnedTomlSectionSlotReader(sharedHookTrust.systemHome)
  return joinTomlBlocks([
    preamble,
    ...sections.map((section) => {
      const slot = getSlot?.(section) ?? null
      const project = isRuntimeProjectTomlSection(section)
      const keep = isRuntimeHookTrustTomlSection(section)
        ? claimSharedHookTrustSection(section, slot, carriedHookTrustKeys)
        : (!project && !isCodexTuiBookkeepingTomlSection(section)) ||
          !runtimeOwnedHeaders.has(getTomlSectionHeaderKey(section)) ||
          (project && getProjectTrustLevel(section.block) === 'untrusted')
      if (keep) {
        return section.block
      }
      const replacement = slot === null ? undefined : takeRuntimeSection?.(slot)
      // The system copy owns the position and its comments, so stale runtime comments cannot persist.
      return replacement ? `${replacement.body}\n${section.trailingTrivia}` : section.trailingTrivia
    })
  ])
}

export function getTomlSections(config: string): TomlSection[] {
  const lines = config.split('\n')
  const sections: TomlSection[] = []
  let sectionStart = -1
  let lastContentLine = -1
  let sectionHeader: string | null = null
  let scanState = createTomlLineScanState()
  const pushSection = (end: number): void => {
    sections.push({
      header: sectionHeader ?? '',
      block: lines.slice(sectionStart, end).join('\n'),
      body: lines.slice(sectionStart, lastContentLine + 1).join('\n'),
      trailingTrivia: lines.slice(lastContentLine + 1, end).join('\n'),
      start: sectionStart,
      table: parseTomlTableHeaderPath(sectionHeader ?? '')
    })
  }

  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index] ?? ''
    const header = isTomlStructuralLine(scanState) ? getTomlTableHeader(line) : null
    if (!header && isTomlContentLine(scanState, line)) {
      lastContentLine = index
    }
    scanState = updateTomlLineScanState(scanState, line)
    if (!header) {
      continue
    }
    if (sectionStart !== -1) {
      pushSection(index)
    }
    sectionStart = index
    lastContentLine = index
    sectionHeader = header
  }

  if (sectionStart !== -1) {
    pushSection(lines.length)
  }
  return sections
}

export function isRuntimePreservedTomlSection(section: TomlSection): boolean {
  return (
    isRuntimeHookTrustTomlSection(section) ||
    isRuntimeProjectTomlSection(section) ||
    isCodexTuiBookkeepingTomlSection(section)
  )
}

// Codex counts its model tip per session here; replacing it each launch restarts the count.
export function isCodexTuiBookkeepingTomlSection(section: TomlSection): boolean {
  return sectionLeafKey(section, ['tui']) === 'model_availability_nux'
}

/** False when the config defines the tip table any other way, which a kept copy would redefine. */
export function definesCodexTuiBookkeepingOnlyAsTable(config: string): boolean {
  const target = ['tui', 'model_availability_nux']
  const overlaps = (path: readonly string[]): boolean =>
    path.length > 0 &&
    target.every((segment, index) => index >= path.length || path[index] === segment)
  let table: string[] = []
  let state = createTomlLineScanState()
  for (const line of config.split('\n')) {
    const structural = isTomlStructuralLine(state)
    state = updateTomlLineScanState(state, line)
    if (!structural) {
      continue
    }
    const header = getTomlTableHeader(line)
    if (header) {
      const parsed = parseTomlTableHeaderPath(header)
      table = parsed?.segments ?? []
      const exact = !!parsed && !parsed.isArray && table.join('\0') === target.join('\0')
      if (!parsed || (!exact && table.length >= target.length && overlaps(table))) {
        return false
      }
      continue
    }
    const key = parseTomlKeyPath(line)
    if (!key || line[key.end] !== '=') {
      continue
    }
    const path = [...table, ...key.segments]
    if (table.join('\0') !== target.join('\0') && overlaps(path)) {
      return false
    }
  }
  return true
}

export function isRuntimeHookTrustTomlSection(section: TomlSection): boolean {
  const table = section.table
  // Preserve the hooks.state parent Codex materializes on Windows, including quoted spellings.
  return !!table && !table.isArray && table.segments[0] === 'hooks' && table.segments[1] === 'state'
}

/**
 * Where a runtime-owned table belongs, matched across homes. Home-owned hook sources must not be
 * shared between runtime homes, so their trust matches by home file instead of by key.
 */
export function createRuntimeOwnedTomlSectionSlotReader(
  home: ResolvedCodexHome
): (section: TomlSection) => string | null {
  const homeFiles = ['hooks.json', 'config.toml'].flatMap((file) => {
    // WSL homes require Linux separators even when Orca runs on Windows.
    const logicalPath = `${home.path.replace(/[\\/]+$/, '')}/${file}`
    return [logicalPath, getResolvedHomeCodexHookSourcePath(logicalPath, () => home.realPath)].map(
      (path) => ({ file, path })
    )
  })
  return (section) => {
    const key = sectionLeafKey(section, ['hooks', 'state'])
    if (key === null) {
      return getTomlSectionHeaderKey(section)
    }
    const sourcePath = CODEX_HOOK_TRUST_KEY.exec(key)?.[1]
    if (sourcePath === undefined) {
      // Do not carry keys whose source cannot be attributed.
      return null
    }
    const homeFile = homeFiles.find(({ path }) => codexHookSourcePathsEqual(sourcePath, path))
    return homeFile ? `hook-home:${homeFile.file}${key.slice(sourcePath.length)}` : `hook:${key}`
  }
}

export function getHookTrustTomlSectionKeys(sections: readonly TomlSection[]): Set<string> {
  const keys = new Set<string>()
  for (const section of sections) {
    const key = sectionLeafKey(section, ['hooks', 'state'])
    if (key !== null) {
      keys.add(key)
    }
  }
  return keys
}

// Runtime trust wins; compare exact keys to retain required Windows separator variants.
function claimSharedHookTrustSection(
  section: TomlSection,
  slot: string | null,
  claimedKeys: Set<string>
): boolean {
  const key = sectionLeafKey(section, ['hooks', 'state'])
  if (key === null || slot !== `hook:${key}` || claimedKeys.has(key)) {
    return false
  }
  claimedKeys.add(key)
  return true
}

function sectionLeafKey(section: TomlSection, parent: readonly string[]): string | null {
  const table = section.table
  if (
    !table ||
    table.isArray ||
    table.segments.length !== parent.length + 1 ||
    parent.some((segment, index) => table.segments[index] !== segment)
  ) {
    return null
  }
  return table.segments.at(-1) ?? null
}

export function isRuntimeProjectTomlSection(section: TomlSection): boolean {
  return sectionLeafKey(section, ['projects']) !== null
}

const CODEX_MCP_SERVER_TABLE_ROOT = 'mcp_servers'

export function getMcpServerTomlSectionName(section: TomlSection): string | null {
  const table = section.table
  if (!table || table.isArray || table.segments[0] !== CODEX_MCP_SERVER_TABLE_ROOT) {
    return null
  }
  return table.segments[1] ?? null
}

export function getTomlSectionHeaderKey(section: TomlSection): string {
  if (isCodexTuiBookkeepingTomlSection(section)) {
    return 'tui:model_availability_nux'
  }
  const projectPath = sectionLeafKey(section, ['projects'])
  return projectPath === null
    ? section.header.trim()
    : `project:${normalizeCodexProjectPathForLookup(projectPath)}`
}

// Match legacy WSL revocations loosely so case drift cannot restore trust.
export function getRevocationTomlSectionHeaderKey(section: TomlSection): string {
  const projectPath = sectionLeafKey(section, ['projects'])
  return projectPath === null
    ? section.header.trim()
    : `project:${normalizeCodexProjectPathForRevocationLookup(projectPath)}`
}

// Deduplicate only projects; hook trust needs distinct Windows separator variants.
export function deduplicateProjectTomlSections(sections: TomlSection[]): TomlSection[] {
  const deduplicated: TomlSection[] = []
  const projectIndexes = new Map<string, number>()
  for (const section of sections) {
    if (!isRuntimeProjectTomlSection(section)) {
      deduplicated.push(section)
      continue
    }
    const key = getTomlSectionHeaderKey(section)
    const existingIndex = projectIndexes.get(key)
    if (existingIndex === undefined) {
      projectIndexes.set(key, deduplicated.length)
      deduplicated.push(section)
      continue
    }
    const existing = deduplicated[existingIndex]
    if (
      existing &&
      getProjectTrustLevel(existing.block) !== 'untrusted' &&
      getProjectTrustLevel(section.block) === 'untrusted'
    ) {
      // Revocation wins regardless of duplicate order.
      deduplicated[existingIndex] = section
    }
  }
  return deduplicated
}

export function getProjectTrustLevel(block: string): 'trusted' | 'untrusted' | null {
  return findProjectTrustLevelEntries(block).find((entry) => entry.value !== null)?.value ?? null
}

export function joinTomlBlocks(blocks: string[]): string {
  const normalizedBlocks = blocks.map((block) => block.trim()).filter((block) => block.length > 0)
  return normalizedBlocks.length === 0 ? '' : `${normalizedBlocks.join('\n\n')}\n`
}

// Seed missing canonical configs from runtime settings while excluding runtime-owned trust.
export function extractOrdinaryCodexSettings(config: string): string {
  const sections = deduplicateProjectTomlSections(getTomlSections(config))
  const projectHeaders = new Set(
    sections
      .filter((section) => isRuntimeProjectTomlSection(section))
      .map((section) => getTomlSectionHeaderKey(section))
  )
  // The daemon override, managed auth store and shared sqlite_home belong to the managed home and must not be promoted.
  return stripCodexSharedSqliteHome(
    stripCodexManagedAuthStore(
      stripCodexDaemonOverride(stripRuntimeOwnedTomlSections(config, projectHeaders))
    )
  ).trimEnd()
}
