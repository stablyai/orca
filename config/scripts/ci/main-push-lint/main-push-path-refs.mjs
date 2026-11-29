// Deterministic short path IDs, display escaping, and escaped-length path/ref bounds for main-push lint output.
// Pure leaf module (Node built-in only) so both the bare-runner planner and the lint reporter can share it.
import { createHash } from 'node:crypto'

export const MAX_LOG_LINE_CHARS = 1_000
export const MAX_INLINE_PATH_CHARS = 120
export const MAX_FULL_PATH_CHARS = 2_000
const MAX_CANDIDATES_SHOWN = 3
const MAX_CANDIDATE_PATH_CHARS = 70
const PATH_REF_ID = /\[p-[0-9a-f]{16}(?:-\d+)?\]/g

export function truncate(value, maxChars) {
  return value.length > maxChars
    ? `${value.slice(0, maxChars)}… (${value.length - maxChars} more characters)`
    : value
}

function pathIdentityKey(text, rawBytes) {
  return rawBytes ? `\0raw\0${text}` : text
}

// Deterministic 64-bit short row id for any exact path; non-UTF-8 paths use a NUL-prefixed namespace so they
// can never collide with valid UTF-8 paths (Git paths cannot contain NUL).
export function pathId(value, { rawBytes = false } = {}) {
  const key = pathIdentityKey(String(value), rawBytes)
  return `p-${createHash('sha256').update(key).digest('hex').slice(0, 16)}`
}

function slotTaken(key, text, identityKey, existing, registry, assignedIds) {
  if (assignedIds?.has(key) && assignedIds.get(key) !== identityKey) {
    return true
  }
  if (Array.isArray(existing)) {
    for (const map of existing) {
      if (map?.has(key) && map.get(key) !== identityKey && map.get(key) !== text) {
        return true
      }
    }
  } else if (
    existing?.has(key) &&
    existing.get(key) !== identityKey &&
    existing.get(key) !== text
  ) {
    return true
  }
  return Boolean(registry?.has(key) && registry.get(key) !== text)
}

function resolvePathId(text, rawBytes, existing, registry, assignedIds) {
  const identityKey = pathIdentityKey(text, rawBytes)
  const base = pathId(text, { rawBytes })
  if (!slotTaken(base, text, identityKey, existing, registry, assignedIds)) {
    return base
  }
  for (let suffix = 2; ; suffix += 1) {
    const candidate = `${base}-${suffix}`
    if (!slotTaken(candidate, text, identityKey, existing, registry, assignedIds)) {
      return candidate
    }
  }
}

// Assign an id that never overwrites a different full path in `assignedIds`, `existing`, or `registry`
// (suffixes `-2`, `-3` on collision). Reserves the namespaced identity key in `assignedIds` immediately.
export function assignPathId(value, registry, { rawBytes = false, existing, assignedIds } = {}) {
  const text = String(value)
  const id = resolvePathId(text, rawBytes, existing, registry, assignedIds)
  assignedIds?.set(id, pathIdentityKey(text, rawBytes))
  registry?.set(id, text)
  return id
}

// One line, with backslashes doubled and C0/C1/line-separator control characters shown as \uXXXX,
// so a value can never start a new log line or hide whitespace (such as U+0085 NEL) before a command.
export function visibleText(value) {
  // oxlint-disable-next-line no-control-regex -- control characters are exactly what this escapes.
  return String(value).replace(/[\\\u0000-\u001f\u007f-\u009f\u2028\u2029]/g, (char) =>
    char === '\\' ? '\\\\' : `\\u${char.charCodeAt(0).toString(16).padStart(4, '0')}`
  )
}

// Single-line log escaping before truncation: neutralizes leading `:` after any Unicode whitespace
// (matching GitHub Actions runner TrimStart()) and every `##[` workflow-command marker.
function escapeLogText(value) {
  return visibleText(value)
    .replace(/^(\s*):/, (_, spaces) => `${spaces}\\u003a`)
    .replaceAll('##[', '##\\u005b')
}

// Largest prefix length <= `limit` that does not split a `\\`, `\uXXXX` escape, or surrogate pair.
function safeEscapedCut(escaped, limit) {
  let index = 0
  while (index < escaped.length) {
    let step = 1
    if (escaped[index] === '\\') {
      step = escaped[index + 1] === '\\' ? 2 : escaped[index + 1] === 'u' ? 6 : 1
    } else if (escaped.codePointAt(index) > 0xffff) {
      step = 2
    }
    if (index + step > limit) {
      break
    }
    index += step
  }
  return index
}

// Fit an already-escaped display string and its omission note strictly within `maxChars`.
export function boundEscaped(escaped, maxChars) {
  if (escaped.length <= maxChars) {
    return escaped
  }
  const maxSuffix = `… (${escaped.length} more characters)`
  if (maxChars <= maxSuffix.length) {
    return maxChars > 1
      ? `${escaped.slice(0, safeEscapedCut(escaped, maxChars - 1))}…`
      : escaped.slice(0, maxChars)
  }
  const kept = safeEscapedCut(escaped, maxChars - maxSuffix.length)
  return `${escaped.slice(0, kept)}… (${escaped.length - kept} more characters)`
}

export function escapedLength(value) {
  return escapeLogText(value).length
}

export function takeEscapedHead(text, maxEscaped, { leading = false } = {}) {
  let out = ''
  let used = 0
  let onlyWhitespace = true
  for (const char of text) {
    const vis = visibleText(char)
    const add =
      vis.length +
      (char === '[' && out.endsWith('##') ? 5 : 0) +
      (leading && char === ':' && onlyWhitespace ? 5 : 0)
    if (used + add > maxEscaped) {
      break
    }
    out += char
    used += add
    if (onlyWhitespace && !/^\s$/.test(vis)) {
      onlyWhitespace = false
    }
  }
  return out
}

function takeEscapedTail(text, maxEscaped) {
  const chars = [...text]
  const kept = []
  let used = 0
  for (let index = chars.length - 1; index >= 0; index -= 1) {
    const char = chars[index]
    const formsMarker =
      char === '#' && kept.length >= 2 && kept.at(-1) === '#' && kept.at(-2) === '['
    const add = visibleText(char).length + (formsMarker ? 5 : 0)
    if (used + add > maxEscaped) {
      break
    }
    kept.push(char)
    used += add
  }
  return kept.toReversed().join('')
}

// Always stays within `maxChars` escaped display characters. Short paths stay verbatim; longer paths
// get their stable short id plus a head…tail excerpt and are recorded in `registry` for the full-path index.
export function formatPathRef(
  value,
  maxChars = MAX_INLINE_PATH_CHARS,
  registry,
  { rawBytes = false, existing, assignedIds } = {}
) {
  const text = String(value)
  if (escapedLength(text) <= maxChars) {
    return text
  }
  const id = resolvePathId(text, rawBytes, existing, registry, assignedIds)
  const prefix = `[${id}] `
  const remaining = maxChars - prefix.length
  if (remaining < 1) {
    if (maxChars >= id.length) {
      assignedIds?.set(id, pathIdentityKey(text, rawBytes))
      registry?.set(id, text)
      return id
    }
    return maxChars > 1
      ? `${takeEscapedHead(text, maxChars - 1, { leading: true })}…`
      : maxChars === 1
        ? '…'
        : ''
  }
  assignedIds?.set(id, pathIdentityKey(text, rawBytes))
  registry?.set(id, text)
  const head = Math.floor((remaining - 1) / 2)
  const tail = remaining - 1 - head
  return `${prefix}${takeEscapedHead(text, head)}…${takeEscapedTail(text, tail)}`
}

// Create a staged read/write view over `base` so rejected candidates leave `base` untouched.
export function stageIds(base) {
  const staged = new Map()
  return {
    staged,
    view: {
      has: (key) => staged.has(key) || Boolean(base?.has(key)),
      get: (key) => (staged.has(key) ? staged.get(key) : base?.get(key)),
      set: (key, val) => staged.set(key, val)
    }
  }
}

export function canonicalPathIdentity(id, fullPath) {
  const rawBase = pathId(fullPath, { rawBytes: true })
  return id === rawBase || id.startsWith(`${rawBase}-`) ? `\0raw\0${fullPath}` : fullPath
}

export function seedRunIds(assignedIds, registry) {
  if (assignedIds) {
    return assignedIds
  }
  const seeded = new Map()
  if (registry) {
    for (const [id, fullPath] of registry) {
      seeded.set(id, canonicalPathIdentity(id, fullPath))
    }
  }
  return seeded
}

export function findStandaloneRefSpans(text, longPaths) {
  if (!text || !longPaths?.size) {
    return []
  }
  const lead = '(?<=^|\\s|(?:^|\\s)[(\\[]+)'
  const bareLead = '(?<=^|\\s|(?:^|\\s)\\(+)'
  const punct = '(?:[,;:.…]|:\\d+:\\d+)(?=$|\\s)'
  const tail = `(?=$|\\s|${punct}|[)\\]]+(?=$|\\s|${punct}))`
  const spans = []
  for (const [id, fullPath] of longPaths) {
    const escaped = id.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    const pattern = new RegExp(`${lead}\\[${escaped}\\]${tail}|${bareLead}${escaped}${tail}`, 'g')
    for (const match of text.matchAll(pattern)) {
      spans.push([id, fullPath, match.index, match.index + match[0].length])
    }
  }
  return spans
}

// Fit `value` within `maxChars` escaped display characters without cutting inside a `[p-...]` ref
// or any recorded `[id, fullPath, start, end]` ref span, returning only surviving spans.
export function clipWithRefs(value, maxChars, refs = []) {
  const text = String(value)
  if (escapedLength(text) <= maxChars) {
    return { text, refs: [...refs] }
  }
  if (maxChars <= 1) {
    return { text: maxChars === 1 ? '…' : '', refs: [] }
  }
  const budget = maxChars - 1
  let cut = 0
  let used = 0
  let onlyWhitespace = true
  while (cut < text.length) {
    const codePoint = text.codePointAt(cut)
    const char = String.fromCodePoint(codePoint)
    const prefix = text.slice(0, cut)
    const vis = visibleText(char)
    const add =
      vis.length +
      (char === '[' && prefix.endsWith('##') ? 5 : 0) +
      (char === ':' && onlyWhitespace ? 5 : 0)
    if (used + add > budget) {
      break
    }
    used += add
    cut += char.length
    if (onlyWhitespace && !/^\s$/.test(vis)) {
      onlyWhitespace = false
    }
  }
  for (const match of text.matchAll(PATH_REF_ID)) {
    if (match.index < cut && match.index + match[0].length > cut) {
      cut = match.index
      break
    }
  }
  for (const [, , start, end] of refs) {
    if (start < cut && end > cut) {
      cut = Math.min(cut, start)
    }
  }
  const trimmed = text.slice(0, cut).replace(/(?:\s*->\s*|,\s*|:\s*|\s+)$/, '')
  return {
    text: `${trimmed}…`,
    refs: refs.filter(([, , , end]) => end <= trimmed.length)
  }
}

// Fit `value` within `maxChars` escaped display characters without cutting inside a `[p-...]` ref.
export function clipWholeRefs(value, maxChars) {
  return clipWithRefs(value, maxChars).text
}

// Bound and escape a full path for step-log output, then split on escape boundaries into <= `maxChunkChars` slices.
export function chunkFullPathForLog(
  fullPath,
  maxTotalChars = MAX_FULL_PATH_CHARS,
  maxChunkChars = 880
) {
  const escaped = boundEscaped(visibleText(fullPath).replaceAll('##[', '##\\u005b'), maxTotalChars)
  const step = Math.max(1, maxChunkChars)
  const parts = []
  let offset = 0
  while (offset < escaped.length) {
    const rest = escaped.slice(offset)
    const size = safeEscapedCut(rest, step) || Math.min(rest.length, step)
    parts.push(rest.slice(0, size))
    offset += size
  }
  return parts.length > 0 ? parts : ['']
}

// Pack bounded path refs within `maxChars` escaped characters and `maxCount`, registering only admitted paths.
export function formatBoundedPathList(
  files,
  {
    maxChars,
    maxCount,
    separator = ' ',
    maxPathChars = MAX_INLINE_PATH_CHARS,
    registry,
    existing,
    assignedIds,
    rawBytes = false
  }
) {
  const shown = []
  let joined = ''
  const itemMaxChars = Math.min(maxPathChars, maxChars)
  if (itemMaxChars < 1) {
    return { text: '', shown: 0, omitted: files.length }
  }
  const listIds = assignedIds ?? new Map()
  const seenMaps = Array.isArray(existing) ? [...existing, registry] : [existing, registry]
  for (const file of files.slice(0, maxCount)) {
    const staged = registry ? new Map() : undefined
    const { staged: stagedIds, view } = stageIds(listIds)
    const ref = formatPathRef(file, itemMaxChars, staged, {
      rawBytes,
      existing: seenMaps,
      assignedIds: view
    })
    const candidate = shown.length === 0 ? ref : `${joined}${separator}${ref}`
    if (escapedLength(candidate) > maxChars) {
      break
    }
    for (const [id, key] of stagedIds) {
      listIds.set(id, key)
    }
    if (staged) {
      for (const [id, fullPath] of staged) {
        registry.set(id, fullPath)
      }
    }
    shown.push(ref)
    joined = candidate
  }
  return {
    text: joined,
    shown: shown.length,
    omitted: files.length - shown.length
  }
}

// Format ambiguous tracked-file candidates with count, stable short ids, and exact ref spans.
export function formatCandidateListWithRefs(candidates, assignedIds, existing) {
  if (candidates.length <= MAX_CANDIDATES_SHOWN) {
    const plain = candidates.join(' or ')
    if (escapedLength(plain) <= 160) {
      return { text: plain, refs: [] }
    }
  }
  const listIds = assignedIds ?? new Map()
  const lead = `${candidates.length} tracked match(es): `
  const shown = []
  const refs = []
  let offset = lead.length
  for (const candidate of candidates.slice(0, MAX_CANDIDATES_SHOWN)) {
    const staged = new Map()
    const ref = formatPathRef(candidate, MAX_CANDIDATE_PATH_CHARS, staged, {
      existing,
      assignedIds: listIds
    })
    if (staged.size > 0) {
      const [[id, fullPath]] = [...staged]
      const tokenLen = ref.startsWith(`[${id}]`) ? id.length + 2 : id.length
      refs.push([id, fullPath, offset, offset + tokenLen])
    }
    shown.push(ref)
    offset += ref.length + 4
  }
  const more =
    candidates.length > MAX_CANDIDATES_SHOWN
      ? `; and ${candidates.length - MAX_CANDIDATES_SHOWN} more`
      : ''
  return { text: `${lead}${shown.join(' or ')}${more}`, refs }
}

// Why a printed path may not name the tracked file: oxlint printed a name that more than one tracked file could
// have produced, or the tracked files could not be read to check it.
export function pathNoticeWithRefs(diagnostic, assignedIds, existing) {
  if (diagnostic.ambiguous) {
    const lead = '[path uncertain: '
    const built = formatCandidateListWithRefs(diagnostic.ambiguous, assignedIds, existing)
    return {
      text: `${lead}${built.text}]`,
      refs: built.refs.map(([id, p, s, e]) => [id, p, lead.length + s, lead.length + e])
    }
  }
  return {
    text: diagnostic.unverified ? '[path unverified: tracked files could not be read]' : '',
    refs: []
  }
}

export function pathNotice(diagnostic, registry, assignedIds) {
  const { text, refs } = pathNoticeWithRefs(diagnostic, seedRunIds(assignedIds, registry), registry)
  if (registry) {
    for (const [id, fullPath] of refs) {
      registry.set(id, fullPath)
    }
  }
  return text
}

// Escaped single-line log text strictly bounded to `maxChars` after escaping and truncation marker.
export function logText(value, maxChars = Number.POSITIVE_INFINITY) {
  return boundEscaped(escapeLogText(value), maxChars)
}

// Resolve pre-shortened `[planId, fullPath, start, end]` policy refs at their exact recorded spans
// (exclusively, so omitted inputs or literal `[p-...]` filenames are never rewritten), returning exact
// output `[id, fullPath, start, end]` spans so downstream clipping drops clipped refs cleanly.
export function formatPolicyWhyWithRefs(policy, maxPathChars = 60, assignedIds, existing) {
  let text = String(policy.why ?? '')
  const runIds = assignedIds ?? new Map()
  if (Array.isArray(policy.longPaths)) {
    const spans = policy.longPaths
      .filter(
        (entry) =>
          Array.isArray(entry) &&
          typeof entry[2] === 'number' &&
          typeof entry[3] === 'number' &&
          text.slice(entry[2], entry[3]) === `[${entry[0]}]`
      )
      .toSorted((a, b) => a[2] - b[2])
    if (spans.length === 0) {
      return { text, refs: [] }
    }
    let rebuilt = ''
    let cursor = 0
    const refs = []
    for (const [, fullPath, start, end] of spans) {
      if (start < cursor) {
        continue
      }
      const assigned = assignPathId(fullPath, undefined, { existing, assignedIds: runIds })
      rebuilt += text.slice(cursor, start)
      const refStart = rebuilt.length
      rebuilt += `[${assigned}]`
      refs.push([assigned, fullPath, refStart, rebuilt.length])
      cursor = end
    }
    return { text: `${rebuilt}${text.slice(cursor)}`, refs }
  }
  const refs = []
  const rawCandidates = [...new Set([...(policy.paths ?? []), policy.dir].filter(Boolean))]
  const rawMatches = rawCandidates
    .filter((candidate) => text.includes(candidate) && escapedLength(candidate) > maxPathChars)
    .toSorted((a, b) => b.length - a.length)
  for (const candidate of rawMatches) {
    if (!text.includes(candidate)) {
      continue
    }
    const staged = new Map()
    const { staged: stagedIds, view } = stageIds(runIds)
    const ref = formatPathRef(candidate, maxPathChars, staged, { existing, assignedIds: view })
    const [[id] = []] = [...staged]
    const delta = ref.length - candidate.length
    let rebuilt = ''
    let cursor = 0
    let shift = 0
    let replaced = false
    for (
      let idx = text.indexOf(candidate, cursor);
      idx !== -1;
      idx = text.indexOf(candidate, cursor)
    ) {
      const insertAt = idx + shift
      if (refs.some(([, , s, e]) => insertAt < e && insertAt + candidate.length > s)) {
        rebuilt += text.slice(cursor, idx + candidate.length)
        cursor = idx + candidate.length
        continue
      }
      replaced = true
      rebuilt += `${text.slice(cursor, idx)}${ref}`
      for (const span of refs) {
        if (span[2] >= insertAt) {
          span[2] += delta
          span[3] += delta
        }
      }
      if (id) {
        const tokenLen = ref.startsWith(`[${id}]`) ? id.length + 2 : id.length
        refs.push([id, candidate, insertAt, insertAt + tokenLen])
      }
      shift += delta
      cursor = idx + candidate.length
    }
    if (replaced) {
      for (const [key, val] of stagedIds) {
        runIds.set(key, val)
      }
      text = `${rebuilt}${text.slice(cursor)}`
    }
  }
  return { text, refs }
}

export function formatPolicyWhy(policy, registry, maxPathChars = 60, assignedIds) {
  const { text, refs } = formatPolicyWhyWithRefs(
    policy,
    maxPathChars,
    seedRunIds(assignedIds, registry),
    registry
  )
  if (registry) {
    for (const [id, fullPath] of refs) {
      registry.set(id, fullPath)
    }
  }
  return text
}
