// Preserve user TOML while managing marker blocks and positively recognized Orca hook tables.

import { parseTomlSingleLineStringValue } from '../codex/configuration/toml/config-toml-line-scan'
import { MANAGED_HOOK_TIMEOUT_SECONDS } from '../agent-hooks/installation/configuration/hook-config-schema'
import { isLoadableToml } from '../agent-hooks/installation/configuration/loadable-toml'
import {
  findManagedTomlBlocks,
  findRecognizedManagedTables,
  stripManagedTomlRegions,
  type ManagedTomlMarkers,
  type ManagedTomlRegion
} from '../agent-hooks/installation/configuration/managed-toml-ownership'

export const KIMI_HOOK_EVENTS = [
  'SessionStart',
  'UserPromptSubmit',
  'PreToolUse',
  'PostToolUse',
  'PostToolUseFailure',
  'PermissionRequest',
  'Stop',
  'StopFailure',
  'Interrupt'
] as const

export const KIMI_MANAGED_HOOK_MARKERS: ManagedTomlMarkers = {
  startMarker: '# >>> orca-managed-kimi-hooks (managed by Orca; do not edit) >>>',
  endMarker: '# <<< orca-managed-kimi-hooks <<<'
}
const MARKERS = KIMI_MANAGED_HOOK_MARKERS
const HOOK_TABLE_HEADER = '[[hooks]]'

export type ManagedCommandMatcher = (command: string | undefined) => boolean

type ManagedHook = { event: string | null; removable: boolean }

// Multiline values and gaps prevent a safe splice, but the command can still identify a live hook.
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
  if (!isManagedCommand(readTomlString(pairs.get('command')))) {
    return null
  }
  return { lineCount: end - index, value: { event: readEventName(pairs.get('event')), removable } }
}

// Basic or literal TOML string, ignoring any inline comment after it.
function readTomlString(value: string | undefined): string | undefined {
  return value === undefined ? undefined : parseTomlSingleLineStringValue(value, 0)?.value
}

// Unreadable command-owned events must report partial, not absent; raw text cannot match a known event.
function readEventName(value: string | undefined): string | null {
  if (value === undefined) {
    return null
  }
  return readTomlString(value) ?? value.trim() ?? null
}

type KimiHookInspection = {
  events: Set<string>
  present: boolean
  complete: boolean
  unsafe: boolean
  regions: ManagedTomlRegion[]
}

export function inspectManagedKimiHooks(
  configText: string,
  isManagedCommand: ManagedCommandMatcher
): KimiHookInspection {
  const { tables, complete } = findRecognizedManagedTables(configText, (lines, index) =>
    matchManagedHookTable(lines, index, isManagedCommand)
  )
  const blocks = findManagedTomlBlocks(configText, MARKERS)
  const regions: ManagedTomlRegion[] = [...blocks]
  const events = new Set<string>()
  let unsafe = false
  let index = 0
  for (const table of tables) {
    if (table.value.event) {
      events.add(table.value.event)
    }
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
  return { events, present: tables.length > 0, complete, unsafe, regions }
}

// Escape Windows fallback paths for TOML basic strings.
function tomlBasicString(value: string): string {
  const escaped = value
    .replace(/\\/g, '\\\\')
    .replace(/"/g, '\\"')
    // Control chars would make Kimi's TOML parser reject the file.
    .replace(/\n/g, '\\n')
    .replace(/\r/g, '\\r')
    .replace(/\t/g, '\\t')
  return `"${escaped}"`
}

export function buildManagedKimiHooksBlock(command: string, eol = '\n'): string {
  const commandLiteral = tomlBasicString(command)
  // Kimi treats matcher as regex (so * is invalid); omit it except to scope SessionStart. Host timeout backs up the normal curl deadline.
  const entries = KIMI_HOOK_EVENTS.map((event) =>
    [
      HOOK_TABLE_HEADER,
      `event = "${event}"`,
      // Why: Kimi awaits SessionStart during a new session's first prompt; only a resume is used.
      ...(event === 'SessionStart' ? ['matcher = "^resume$"'] : []),
      `command = ${commandLiteral}`,
      `timeout = ${MANAGED_HOOK_TIMEOUT_SECONDS}`
    ].join(eol)
  )
  return [MARKERS.startMarker, ...entries, MARKERS.endMarker].join(eol)
}

function detectEol(configText: string): string {
  return configText.includes('\r\n') ? '\r\n' : '\n'
}

/**
 * Text to write, or null to leave the file alone. installed is false when Orca's [[hooks]] would make
 * Kimi reject the file (e.g. beside an inline `hooks = [...]`); the text then only drops Orca's own regions.
 */
export function applyManagedKimiHooks(
  configText: string,
  command: string,
  isManagedCommand: ManagedCommandMatcher
): { text: string; installed: boolean } | null {
  const eol = detectEol(configText)
  const inspection = inspectManagedKimiHooks(configText, isManagedCommand)
  if (inspection.unsafe || !inspection.complete) {
    return null
  }
  const removed = stripKimiHooks(configText, inspection.regions)
  const withoutManaged = removed.text.replace(/\s+$/, '')
  const block = buildManagedKimiHooksBlock(command, eol)
  const next =
    withoutManaged.length > 0 ? `${withoutManaged}${eol}${eol}${block}${eol}` : `${block}${eol}`
  // A config already broken for other reasons still gets the block, as before, so hooks work once fixed.
  if (isLoadableToml(next) || !isLoadableToml(withoutManaged)) {
    return { text: next, installed: true }
  }
  // Older installs appended a block beside an inline hooks array (#49505); dropping it lets Kimi load again.
  return removed.changed ? { text: removed.text, installed: false } : null
}

export function removeManagedKimiHooks(
  configText: string,
  isManagedCommand: ManagedCommandMatcher
): { text: string; changed: boolean } {
  return stripKimiHooks(configText, inspectManagedKimiHooks(configText, isManagedCommand).regions)
}

function stripKimiHooks(
  configText: string,
  regions: readonly ManagedTomlRegion[]
): { text: string; changed: boolean } {
  const stripped = stripManagedTomlRegions(configText, regions)
  if (!stripped.changed) {
    return { text: configText, changed: false }
  }
  const eol = detectEol(configText)
  const trimmed = stripped.text.replace(/\s+$/, '')
  return { text: trimmed.length > 0 ? `${trimmed}${eol}` : '', changed: true }
}
