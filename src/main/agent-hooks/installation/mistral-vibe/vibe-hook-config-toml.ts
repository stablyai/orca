// Orca's `[[hooks]]` entries in Mistral Vibe's hooks.toml: a marker block of self-contained tables,
// each named `orca-status-*`, recognized again by name and command. The user's entries stay byte for byte.

import { parseTomlSingleLineStringValue } from '../../../codex/configuration/toml/config-toml-line-scan'
import { MANAGED_HOOK_TIMEOUT_SECONDS } from '../configuration/hook-config-schema'
import { isLoadableToml } from '../configuration/loadable-toml'
import {
  findManagedTomlBlocks,
  findRecognizedManagedTables,
  stripManagedTomlRegions,
  type ManagedTomlMarkers,
  type ManagedTomlRegion
} from '../configuration/managed-toml-ownership'

type VibeManagedHook = { name: string; type: string; match?: string }

/**
 * Vibe matches an agent event against the agent's name (`main` for the session's own agent), a
 * session_start against its source. Every tool call reports, a subagent's too (the listener drops
 * those by their parent session); `notification` carries approvals, questions and failed turns.
 */
export const VIBE_MANAGED_HOOKS: readonly VibeManagedHook[] = [
  // Vibe holds a new session's first message until session_start returns; only a resume is used.
  { name: 'orca-status-session-start', type: 'session_start', match: 'resume' },
  { name: 'orca-status-pre-agent', type: 'pre_agent', match: 'main' },
  { name: 'orca-status-pre-tool', type: 'pre_tool' },
  { name: 'orca-status-post-tool', type: 'post_tool' },
  { name: 'orca-status-notification', type: 'notification' },
  { name: 'orca-status-post-agent', type: 'post_agent', match: 'main' }
]

export const VIBE_MANAGED_HOOK_MARKERS: ManagedTomlMarkers = {
  startMarker: '# >>> orca-managed-vibe-hooks (managed by Orca; do not edit) >>>',
  endMarker: '# <<< orca-managed-vibe-hooks <<<'
}
const MARKERS = VIBE_MANAGED_HOOK_MARKERS
const HOOK_TABLE_HEADER = '[[hooks]]'
const MANAGED_NAME_PREFIX = 'orca-status-'

export type ManagedCommandMatcher = (command: string | undefined) => boolean

type ManagedHook = { name: string; removable: boolean }

// Basic or literal TOML string, ignoring any inline comment after it.
function readTomlString(value: string | undefined): string | undefined {
  return value === undefined ? undefined : parseTomlSingleLineStringValue(value, 0)?.value
}

// Multiline values and gaps prevent a safe splice, but the name and command still identify the entry.
function matchManagedHookTable(
  lines: readonly (string | null)[],
  index: number,
  isManagedCommand: ManagedCommandMatcher
): { lineCount: number; value: ManagedHook } | null {
  if (lines[index]?.trim() !== HOOK_TABLE_HEADER) {
    return null
  }
  const pairs = new Map<string, string>()
  let end = index + 1
  let removable = true
  for (let cursor = end; cursor < lines.length; cursor++) {
    const line = lines[cursor]?.trim()
    if (line === undefined) {
      removable = false
      end = cursor + 1
      continue
    }
    if (line.startsWith('[')) {
      break
    }
    if (line === '' || line.startsWith('#')) {
      continue
    }
    const pair = line.match(/^([A-Za-z_][\w-]*)\s*=\s*(.*)$/)
    if (!pair || pairs.has(pair[1])) {
      return null
    }
    if (cursor !== end) {
      removable = false
    }
    pairs.set(pair[1], pair[2].trim())
    end = cursor + 1
  }
  const name = readTomlString(pairs.get('name'))
  if (
    !name?.startsWith(MANAGED_NAME_PREFIX) ||
    !isManagedCommand(readTomlString(pairs.get('command')))
  ) {
    return null
  }
  return { lineCount: end - index, value: { name, removable } }
}

type VibeHookInspection = {
  /** Names of Orca's entries present. */
  names: Set<string>
  present: boolean
  complete: boolean
  unsafe: boolean
  regions: ManagedTomlRegion[]
}

export function inspectManagedVibeHooks(
  hooksText: string,
  isManagedCommand: ManagedCommandMatcher
): VibeHookInspection {
  const { tables, complete } = findRecognizedManagedTables(hooksText, (lines, index) =>
    matchManagedHookTable(lines, index, isManagedCommand)
  )
  const blocks = findManagedTomlBlocks(hooksText, MARKERS)
  const regions: ManagedTomlRegion[] = [...blocks]
  const names = new Set<string>()
  let unsafe = false
  let index = 0
  for (const table of tables) {
    names.add(table.value.name)
    if (table.value.removable) {
      regions.push(table)
      continue
    }
    // A complete marker pair owns the whole table even after hand edits.
    while (index < blocks.length && blocks[index].endOffset <= table.startOffset) {
      index++
    }
    const block = blocks[index]
    if (
      !block?.terminated ||
      block.startOffset > table.startOffset ||
      block.endOffset < table.endOffset
    ) {
      unsafe = true
    }
  }
  return { names, present: tables.length > 0, complete, unsafe, regions }
}

function tomlBasicString(value: string): string {
  const escaped = value
    .replace(/\\/g, '\\\\')
    .replace(/"/g, '\\"')
    .replace(/\n/g, '\\n')
    .replace(/\r/g, '\\r')
    .replace(/\t/g, '\\t')
  return `"${escaped}"`
}

export function buildManagedVibeHooksBlock(command: string, eol = '\n'): string {
  const commandLiteral = tomlBasicString(command)
  // Each table stands alone: Vibe's hooks editor rewrites one entry at a time.
  const entries = VIBE_MANAGED_HOOKS.map((hook) =>
    [
      HOOK_TABLE_HEADER,
      `name = ${tomlBasicString(hook.name)}`,
      `type = ${tomlBasicString(hook.type)}`,
      ...(hook.match ? [`match = ${tomlBasicString(hook.match)}`] : []),
      `command = ${commandLiteral}`,
      `timeout = ${MANAGED_HOOK_TIMEOUT_SECONDS}`
    ].join(eol)
  )
  return [MARKERS.startMarker, ...entries, MARKERS.endMarker].join(eol + eol)
}

function detectEol(text: string): string {
  return text.includes('\r\n') ? '\r\n' : '\n'
}

function stripVibeHooks(
  hooksText: string,
  regions: readonly ManagedTomlRegion[]
): { text: string; changed: boolean } {
  const stripped = stripManagedTomlRegions(hooksText, regions)
  if (!stripped.changed) {
    return { text: hooksText, changed: false }
  }
  const eol = detectEol(hooksText)
  const trimmed = stripped.text.replace(/\s+$/, '')
  return { text: trimmed.length > 0 ? `${trimmed}${eol}` : '', changed: true }
}

/**
 * Text to write, or null to leave the file alone. installed is false when Orca's `[[hooks]]` would
 * make Vibe reject the file (beside an inline `hooks = [...]`); the text then only drops Orca's own.
 */
export function applyManagedVibeHooks(
  hooksText: string,
  command: string,
  isManagedCommand: ManagedCommandMatcher
): { text: string; installed: boolean } | null {
  const eol = detectEol(hooksText)
  const inspection = inspectManagedVibeHooks(hooksText, isManagedCommand)
  if (inspection.unsafe || !inspection.complete) {
    return null
  }
  const removed = stripVibeHooks(hooksText, inspection.regions)
  const withoutManaged = removed.text.replace(/\s+$/, '')
  const block = buildManagedVibeHooksBlock(command, eol)
  const next =
    withoutManaged.length > 0 ? `${withoutManaged}${eol}${eol}${block}${eol}` : `${block}${eol}`
  // A file already broken for other reasons still gets the block, so hooks work once it's fixed.
  if (isLoadableToml(next) || !isLoadableToml(withoutManaged)) {
    return { text: next, installed: true }
  }
  return removed.changed ? { text: removed.text, installed: false } : null
}

export function removeManagedVibeHooks(
  hooksText: string,
  isManagedCommand: ManagedCommandMatcher
): { text: string; changed: boolean } {
  return stripVibeHooks(hooksText, inspectManagedVibeHooks(hooksText, isManagedCommand).regions)
}
