import type { CodexHookTrustWrite } from './config-toml-trust'
import {
  computeCodexTrustKey,
  getCodexTrustHashToWrite,
  normalizeCodexHookTrustLookupKey,
  normalizeCodexTrustSourcePath,
  parseCodexTrustKey,
  usesWindowsCodexPathSeparators
} from '../identity/codex-trust-identity'
import { findAllHookTrustBlocks, findHookTrustBlockRanges } from './config-toml-hook-trust-blocks'
import {
  buildNonTableHookTrustEdits,
  isNonTableHookTrustDisabled
} from './config-toml-hook-trust-inline-edit'
import { findHookTrustNonTableEntries } from './config-toml-hook-trust-inline-scan'
import {
  CODEX_HOOK_TRUST_KEY,
  escapeTomlBasicString
} from '../../configuration/toml/config-toml-syntax'
import { repairOrcaDuplicateTrustTables } from './config-toml-project-duplicate-repair'
import { parseTomlTableHeaderPath } from '../../configuration/toml/config-toml-key-path'
import {
  createTomlLineScanState,
  getTomlTableHeader,
  isTomlStructuralLine,
  updateTomlLineScanState
} from '../../configuration/toml/config-toml-line-scan'

export function upsertHookTrustContent(
  existingContent: string,
  entries: readonly CodexHookTrustWrite[]
): string {
  const existing = repairOrcaDuplicateTrustTables(stripLeadingBom(existingContent))
  const prepared = entries.some((entry) =>
    usesWindowsCodexPathSeparators(normalizeCodexTrustSourcePath(entry.sourcePath))
  )
    ? ensureHooksStateParentTable(existing)
    : existing
  if (entries.length === 0) {
    return prepared
  }
  const existingTables = Map.groupBy(findAllHookTrustBlocks(prepared), ({ key }) =>
    normalizeCodexHookTrustLookupKey(key)
  )
  const { entriesByLookupKey: existingNonTables } = findHookTrustNonTableEntries(prepared)
  const writes = new Map<string, { key: string; entry: CodexHookTrustWrite; enabled?: boolean }>()
  for (const entry of entries) {
    const key = computeCodexTrustKey(entry)
    const lookupKey = normalizeCodexHookTrustLookupKey(key)
    writes.set(lookupKey, { key, entry, enabled: entry.enabled ?? writes.get(lookupKey)?.enabled })
  }
  const edits: { start: number; end: number; text: string }[] = []
  const added: string[] = []
  for (const [lookupKey, { key, entry, enabled: explicitEnabled }] of writes) {
    const tables = existingTables.get(lookupKey) ?? []
    const nonTables = existingNonTables.get(lookupKey) ?? []
    const hash = getCodexTrustHashToWrite(entry)
    const enabled =
      explicitEnabled ??
      (!tables.some((table) => isBlockDisabled(prepared.slice(table.start, table.end))) &&
        !isNonTableHookTrustDisabled(prepared, nonTables))
    if (tables.length === 0 && nonTables.length === 0) {
      added.push(
        ...getTrustKeyWriteVariants(key).map((spelling) => buildTrustBlock(spelling, hash, enabled))
      )
      continue
    }
    const missing = new Set(getTrustKeyWriteVariants(key))
    if (nonTables.length > 0) {
      edits.push(
        ...buildNonTableHookTrustEdits(
          prepared,
          nonTables,
          missing,
          hash,
          enabled,
          formatHookStateTableKey,
          tables.length === 0
        )
      )
    }
    if (tables.length === 0) {
      continue
    }
    const kept = new Set(tables.filter((table) => missing.delete(table.key)))
    const last = tables.at(-1)
    for (const table of tables) {
      // Every table stays where it is; an outdated spelling makes way for a missing one.
      const [spelling] = kept.has(table) ? [table.key] : missing
      missing.delete(spelling ?? '')
      const current = prepared.slice(table.start, table.end)
      const extra =
        spelling !== undefined && table === last && missing.size > 0
          ? [...missing].map((variant) => `\n\n${buildTrustBlock(variant, hash, enabled)}`).join('')
          : ''
      const text =
        spelling === undefined
          ? ''
          : `${buildTrustBlock(spelling, hash, enabled)}${extra}${keepBlockSeparator(current)}`
      if (text !== current) {
        edits.push({ start: table.start, end: table.end, text })
      }
    }
  }
  if (edits.length === 0) {
    return appendHookTrustBlocks(prepared, added)
  }
  const chunks: string[] = []
  let cursor = 0
  for (const edit of edits.toSorted(
    (left, right) => left.start - right.start || left.end - right.end
  )) {
    chunks.push(prepared.slice(cursor, edit.start), edit.text)
    cursor = edit.end
  }
  chunks.push(prepared.slice(cursor))
  return appendHookTrustBlocks(chunks.join(''), added)
}

export function removeHookTrustContent(content: string, keys: readonly string[]): string {
  const normalizedKeys = new Set(keys.map(normalizeCodexHookTrustLookupKey))
  const ranges = findHookTrustBlockRanges(content, normalizedKeys)
  if (ranges.length === 0) {
    return content
  }
  let cursor = 0
  let updated = ''
  for (const range of ranges) {
    updated += content.slice(cursor, range.start)
    cursor = range.end
  }
  return updated + content.slice(cursor)
}

/** Move existing approvals without rehashing; unknown stored key shapes prevent all moves. */
export function moveHookTrustContent(
  existingContent: string,
  moves: readonly { oldKey: string; newKey: string }[]
): string {
  const content = stripLeadingBom(existingContent)
  if (findAllHookTrustBlocks(content).some(({ key }) => !CODEX_HOOK_TRUST_KEY.test(key))) {
    return existingContent
  }
  const bodies = moves.flatMap(({ oldKey, newKey }) => {
    const [range] = findHookTrustBlockRanges(
      content,
      new Set([normalizeCodexHookTrustLookupKey(oldKey)])
    )
    return range ? [{ newKey, body: content.slice(range.contentStart, range.end).trimEnd() }] : []
  })
  let updated = removeHookTrustContent(content, [
    ...moves.map(({ oldKey }) => oldKey),
    ...moves.map(({ newKey }) => newKey)
  ])
  if (
    bodies.some(({ newKey }) =>
      usesWindowsCodexPathSeparators(parseCodexTrustKey(newKey)?.sourcePath ?? '')
    )
  ) {
    updated = ensureHooksStateParentTable(updated)
  }
  return appendHookTrustBlocks(
    updated,
    bodies.flatMap(({ newKey, body }) =>
      getTrustKeyWriteVariants(newKey).map(
        (key) => `[hooks.state.${formatHookStateTableKey(key)}]${body ? `\n${body}` : ''}`
      )
    )
  )
}

export function readHookTrustBlockTexts(content: string, key: string): string[] {
  return findHookTrustBlockRanges(content, new Set([normalizeCodexHookTrustLookupKey(key)])).map(
    (range) => content.slice(range.start, range.end).trimEnd()
  )
}

export function restoreHookTrustBlockContent(
  content: string,
  restores: readonly { key: string; blocks: readonly string[] }[]
): string {
  return appendHookTrustBlocks(
    removeHookTrustContent(
      content,
      restores.map(({ key }) => key)
    ),
    restores.flatMap(({ blocks }) => blocks)
  )
}

function appendHookTrustBlocks(content: string, blocks: readonly string[]): string {
  if (blocks.length === 0) {
    return content
  }
  return `${content}${getAppendSeparator(content.slice(-2))}${blocks.join('\n\n')}\n`
}

function getAppendSeparator(ending: string): string {
  return ending.length === 0 || ending.endsWith('\n\n') ? '' : ending.endsWith('\n') ? '\n' : '\n\n'
}

// Keep the gap before the next table so rewriting an unchanged approval leaves the file unchanged.
function keepBlockSeparator(replaced: string): string {
  const separator = replaced.slice(replaced.trimEnd().length)
  return separator.includes('\n') ? separator : '\n'
}

// The header line cannot match, so scanning the whole range equals scanning its body.
function isBlockDisabled(block: string): boolean {
  const enabledMatch = /^[ \t]*enabled[ \t]*=[ \t]*(true|false)[ \t\r]*(?:#.*)?$/m.exec(block)
  return enabledMatch?.[1] === 'false'
}

function buildTrustBlock(key: string, hash: string, enabled: boolean): string {
  return [
    `[hooks.state.${formatHookStateTableKey(key)}]`,
    `enabled = ${enabled}`,
    `trusted_hash = "${escapeTomlBasicString(hash)}"`
  ].join('\n')
}

function formatHookStateTableKey(key: string): string {
  const parsed = parseCodexTrustKey(key)
  if (parsed && usesWindowsCodexPathSeparators(parsed.sourcePath) && !key.includes("'")) {
    return `'${key}'`
  }
  return `"${escapeTomlBasicString(key)}"`
}

/** Write both separator forms for Windows trust keys. */
export function getTrustKeyWriteVariants(key: string): string[] {
  const parsed = parseCodexTrustKey(key)
  if (!parsed || !usesWindowsCodexPathSeparators(parsed.sourcePath)) {
    return [key]
  }
  const suffix = `:${parsed.eventLabel}:${parsed.groupIndex}:${parsed.handlerIndex}`
  return [
    `${parsed.sourcePath.replace(/\//g, '\\')}${suffix}`,
    `${parsed.sourcePath.replace(/\\/g, '/')}${suffix}`
  ].filter((variant, index, variants) => variants.indexOf(variant) === index)
}

function ensureHooksStateParentTable(content: string): string {
  const { hasParent, firstChildOffset } = findHooksStateHeaders(content)
  if (hasParent || findHookTrustNonTableEntries(content).hasImplicitHooksStateParent) {
    return content
  }
  const eol = content.includes('\r\n') ? '\r\n' : '\n'
  const parent = `[hooks.state]${eol}`
  if (firstChildOffset !== null) {
    return `${content.slice(0, firstChildOffset)}${parent}${eol}${content.slice(firstChildOffset)}`
  }
  if (content.length === 0) {
    return parent
  }
  const separator = content.endsWith(`${eol}${eol}`) ? '' : content.endsWith(eol) ? eol : eol + eol
  return `${content}${separator}${parent}`
}

// Quoted and bare hooks.state headers identify the same table.
function findHooksStateHeaders(content: string): {
  hasParent: boolean
  firstChildOffset: number | null
} {
  let firstChildOffset: number | null = null
  let cursor = 0
  let scanState = createTomlLineScanState()
  while (cursor < content.length) {
    const newlineIndex = content.indexOf('\n', cursor)
    const lineEnd = newlineIndex === -1 ? content.length : newlineIndex
    const line = content.slice(cursor, lineEnd).replace(/\r$/, '')
    if (isTomlStructuralLine(scanState)) {
      const header = getTomlTableHeader(line)
      const table = header === null ? null : parseTomlTableHeaderPath(header)
      if (
        table &&
        !table.isArray &&
        table.segments[0] === 'hooks' &&
        table.segments[1] === 'state'
      ) {
        if (table.segments.length === 2) {
          return { hasParent: true, firstChildOffset }
        }
        firstChildOffset ??= cursor
      }
    }
    scanState = updateTomlLineScanState(scanState, line)
    if (newlineIndex === -1) {
      break
    }
    cursor = newlineIndex + 1
  }
  return { hasParent: false, firstChildOffset }
}

function stripLeadingBom(content: string): string {
  return content.charCodeAt(0) === 0xfeff ? content.slice(1) : content
}
