// Deterministic short path IDs, display escaping, and escaped-length path/ref bounds for main-push lint output.
// Pure leaf module (Node built-in only) so both the bare-runner planner and the lint reporter can share it.
import { createHash } from 'node:crypto'

export const MAX_LOG_LINE_CHARS = 1_000
export const MAX_INLINE_PATH_CHARS = 120
const MAX_CANDIDATES_SHOWN = 3
const MAX_CANDIDATE_PATH_CHARS = 70
const PATH_REF_ID = /\[p-[0-9a-f]{16}(?:-\d+)?\]/g

export function safeUtf16Cut(value, maxChars) {
  const text = String(value)
  let cut = Math.max(0, Math.min(text.length, maxChars))
  const hi = cut > 0 ? text.charCodeAt(cut - 1) : 0
  const lo = cut < text.length ? text.charCodeAt(cut) : 0
  if (hi >= 0xd800 && hi <= 0xdbff && lo >= 0xdc00 && lo <= 0xdfff) {
    cut -= 1
  }
  return cut
}

export function truncate(value, maxChars, extraOmitted = 0) {
  const text = String(value)
  const extra = Math.max(0, extraOmitted)
  if (text.length <= maxChars && extra === 0) {
    return text
  }
  const cut = text.length > maxChars ? safeUtf16Cut(text, maxChars) : text.length
  const omitted = text.length - cut + extra
  return omitted > 0 ? `${text.slice(0, cut)}… (${omitted} more characters)` : text
}

// Recover the pre-note prefix and omitted character count from a value previously bounded by `truncate()`.
export function unwrapTruncated(value, omitted = 0) {
  const text = String(value ?? '')
  if (omitted > 0) {
    const suffix = `… (${omitted} more characters)`
    if (text.endsWith(suffix)) {
      return { text: text.slice(0, -suffix.length), omitted }
    }
  }
  return { text, omitted: 0 }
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
  const existingMaps = Array.isArray(existing) ? existing : existing ? [existing] : []
  for (const map of existingMaps) {
    if (map?.has(key) && map.get(key) !== identityKey && map.get(key) !== text) {
      return true
    }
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

// Display a non-UTF-8 raw-byte string (`\\` for literal backslash, `\xNN` for bytes >= 0x80),
// escaping remaining control characters as `\xNN` without double-escaping existing byte escapes.
export function visibleRawBytes(value) {
  // oxlint-disable-next-line no-control-regex -- control characters are escaped as exact byte sequences.
  return String(value).replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/g, (char) => {
    const code = char.charCodeAt(0)
    return code <= 0xff
      ? `\\x${code.toString(16).padStart(2, '0')}`
      : `\\u${code.toString(16).padStart(4, '0')}`
  })
}

// Single-line log escaping before truncation: neutralizes leading `:` after any Unicode whitespace
// (matching GitHub Actions runner TrimStart()) and every `##[` workflow-command marker.
function escapeLogText(value) {
  return visibleText(value)
    .replace(/^(\s*):/, (_, spaces) => `${spaces}\\u003a`)
    .replaceAll('##[', '##\\u005b')
}

// Walk `escaped` on whole `\\`, `\uXXXX`, or surrogate units, returning the prefix length <= `limit`,
// the raw UTF-16 units in that prefix, and the total raw UTF-16 units in `escaped`.
function scanEscaped(escaped, limit) {
  let index = 0
  let cut = 0
  let cutRaw = 0
  let totalRaw = 0
  let cutting = true
  while (index < escaped.length) {
    let step = 1
    let raw = 1
    if (escaped[index] === '\\') {
      const next = escaped[index + 1]
      step = next === '\\' ? 2 : next === 'u' ? 6 : next === 'x' ? 4 : 1
    } else if (escaped.codePointAt(index) > 0xffff) {
      step = 2
      raw = 2
    }
    if (cutting && index + step <= limit) {
      cut = index + step
      cutRaw = totalRaw + raw
    } else {
      cutting = false
    }
    index += step
    totalRaw += raw
  }
  return { cut, cutRaw, totalRaw }
}

const safeEscapedCut = (escaped, limit) => scanEscaped(escaped, limit).cut

// Fit an already-escaped display string strictly within `maxChars`, counting omitted raw UTF-16 units.
export function boundEscaped(escaped, maxChars, extraOmitted = 0) {
  const extra = Math.max(0, extraOmitted)
  if (extra === 0 && escaped.length <= maxChars) {
    return escaped
  }
  if (extra > 0) {
    const exactSuffix = `… (${extra} more characters)`
    if (escaped.length + exactSuffix.length <= maxChars) {
      return `${escaped}${exactSuffix}`
    }
  }
  if (maxChars <= 1) {
    return maxChars === 1 ? '…' : ''
  }
  const { totalRaw } = scanEscaped(escaped, 0)
  const maxSuffix = `… (${totalRaw + extra} more characters)`
  if (maxChars <= maxSuffix.length) {
    return `${escaped.slice(0, safeEscapedCut(escaped, maxChars - 1))}…`
  }
  const { cut, cutRaw } = scanEscaped(escaped, maxChars - maxSuffix.length)
  return `${escaped.slice(0, cut)}… (${totalRaw - cutRaw + extra} more characters)`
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
export function formatPathRef(value, maxChars = MAX_INLINE_PATH_CHARS, registry, opts = {}) {
  const { rawBytes = false, existing, assignedIds } = opts
  const text = String(value)
  if (escapedLength(text) <= maxChars) {
    return text
  }
  const id = resolvePathId(text, rawBytes, existing, registry, assignedIds)
  const commit = (shown) => {
    assignedIds?.set(id, pathIdentityKey(text, rawBytes))
    registry?.set(id, text)
    return shown
  }
  const tinyFallback = () => {
    if (maxChars <= 1) {
      return maxChars === 1 ? '…' : ''
    }
    if (!rawBytes) {
      return `${takeEscapedHead(text, maxChars - 1, { leading: true })}…`
    }
    const rawSafe = visibleRawBytes(text)
    let cut = safeEscapedCut(rawSafe, maxChars - 1)
    while (cut > 0 && escapedLength(`${rawSafe.slice(0, cut)}…`) > maxChars) {
      cut = safeEscapedCut(rawSafe, cut - 1)
    }
    return `${rawSafe.slice(0, cut)}…`
  }
  if (rawBytes) {
    const labeled = `[${id}] (raw bytes)`
    const chosen = [labeled, `[${id}]`, id].find((candidate) => maxChars >= candidate.length)
    return chosen ? commit(chosen) : tinyFallback()
  }
  const prefix = `[${id}] `
  const remaining = maxChars - prefix.length
  if (remaining < 1) {
    return maxChars >= id.length ? commit(id) : tinyFallback()
  }
  const head = Math.floor((remaining - 1) / 2)
  return commit(
    `${prefix}${takeEscapedHead(text, head)}…${takeEscapedTail(text, remaining - 1 - head)}`
  )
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

export function isRawPathId(id, fullPath) {
  const rawBase = pathId(fullPath, { rawBytes: true })
  return id === rawBase || id.startsWith(`${rawBase}-`)
}

export function canonicalPathIdentity(id, fullPath) {
  return isRawPathId(id, fullPath) ? `\0raw\0${fullPath}` : fullPath
}

export function seedRunIds(assignedIds, registry) {
  return (
    assignedIds ??
    new Map([...(registry ?? [])].map(([id, p]) => [id, canonicalPathIdentity(id, p)]))
  )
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

// Escape a full path for step-log output (optionally bounded when `maxTotalChars` is finite),
// then split on escape/surrogate boundaries into <= `maxChunkChars` slices.
export function chunkFullPathForLog(
  fullPath,
  maxTotalChars = Number.POSITIVE_INFINITY,
  maxChunkChars = 880,
  { rawBytes = false } = {}
) {
  const rawEscaped = rawBytes
    ? visibleRawBytes(fullPath).replaceAll('##[', '##\\x5b')
    : visibleText(fullPath).replaceAll('##[', '##\\u005b')
  const step = Number.isNaN(maxChunkChars) ? 0 : Math.floor(maxChunkChars)
  if (step < 1) {
    throw new RangeError(`chunkFullPathForLog maxChunkChars (${maxChunkChars}) must be at least 1`)
  }
  const escaped = Number.isFinite(maxTotalChars)
    ? boundEscaped(rawEscaped, maxTotalChars)
    : rawEscaped
  const parts = []
  let offset = 0
  while (offset < escaped.length) {
    const window = escaped.slice(offset, offset + step + 6)
    const size = safeEscapedCut(window, step)
    if (size === 0) {
      throw new RangeError(
        `chunkFullPathForLog maxChunkChars (${maxChunkChars}) cannot fit a complete escape or Unicode code point`
      )
    }
    parts.push(window.slice(0, size))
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
    staged?.forEach((fullPath, id) => registry.set(id, fullPath))
    shown.push(ref)
    joined = candidate
  }
  return { text: joined, shown: shown.length, omitted: files.length - shown.length }
}

// Format ambiguous tracked-file candidates with count, stable short ids, and exact ref spans.
export function formatCandidateListWithRefs(candidates, assignedIds, existing) {
  const isRaw = (c) => Boolean(typeof c === 'object' && c?.rawBytes)
  if (candidates.length <= MAX_CANDIDATES_SHOWN && !candidates.some(isRaw)) {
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
    const ref = isRaw(candidate)
      ? `[${assignPathId(candidate.path, staged, { rawBytes: true, existing, assignedIds: listIds })}] (raw bytes)`
      : formatPathRef(candidate, MAX_CANDIDATE_PATH_CHARS, staged, {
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
  const extra = candidates.length - MAX_CANDIDATES_SHOWN
  return {
    text: `${lead}${shown.join(' or ')}${extra > 0 ? `; and ${extra} more` : ''}`,
    refs
  }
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
  refs.forEach(([id, fullPath]) => registry?.set(id, fullPath))
  return text
}

// Escaped single-line log text strictly bounded to `maxChars` after escaping and truncation marker.
export function logText(value, maxChars = Number.POSITIVE_INFINITY, extraOmitted = 0) {
  return boundEscaped(escapeLogText(value), maxChars, extraOmitted)
}

// Resolve pre-shortened `[planId, fullPath, start, end]` policy refs at their exact recorded spans
// (exclusively, so omitted inputs or literal `[p-...]` filenames are never rewritten), returning exact
// output `[id, fullPath, start, end]` spans so downstream clipping drops clipped refs cleanly.
export function formatPolicyWhyWithRefs(policy, maxPathChars = 60, assignedIds, existing) {
  let text = String(policy.why ?? '')
  const runIds = assignedIds ?? new Map()
  if (Array.isArray(policy.longPaths)) {
    const isInputSpan = (e) =>
      Array.isArray(e) &&
      typeof e[0] === 'string' &&
      typeof e[1] === 'number' &&
      typeof e[2] === 'number' &&
      e[1] >= 0 &&
      e[2] >= e[1] &&
      e[2] <= text.length
    const isRefSpan = (e) =>
      Array.isArray(e) &&
      typeof e[2] === 'number' &&
      typeof e[3] === 'number' &&
      text.slice(e[2], e[3]) === `[${e[0]}]`
    const rawInputSpans = Array.isArray(policy.inputSpans)
      ? policy.inputSpans.filter(isInputSpan)
      : null
    const spans = policy.longPaths.filter(isRefSpan).toSorted((a, b) => a[2] - b[2])
    if (spans.length === 0) {
      return { text, refs: [], inputSpans: rawInputSpans }
    }
    let rebuilt = ''
    let cursor = 0
    const refs = []
    const shifts = []
    for (const [, fullPath, start, end] of spans) {
      if (start < cursor) {
        continue
      }
      const assigned = assignPathId(fullPath, undefined, { existing, assignedIds: runIds })
      rebuilt += text.slice(cursor, start)
      const refStart = rebuilt.length
      rebuilt += `[${assigned}]`
      refs.push([assigned, fullPath, refStart, rebuilt.length])
      const delta = rebuilt.length - refStart - (end - start)
      if (delta !== 0) {
        shifts.push([end, delta])
      }
      cursor = end
    }
    const shiftPos = (pos) => shifts.reduce((acc, [at, d]) => (at <= pos ? acc + d : acc), pos)
    const inputSpans =
      rawInputSpans?.map(([file, s, e]) => [file, shiftPos(s), shiftPos(e)]) ?? null
    return { text: `${rebuilt}${text.slice(cursor)}`, refs, inputSpans }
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
  return { text, refs, inputSpans: null }
}

const COMPACT_POLICY_INPUT_COUNT =
  /^(extends|depends on) (\d+) changed input\(s\) \(\d+ shown; \d+ more\)/

function retainedPolicyInputs(policy, fullText, clipped, inputSpans, preShown) {
  const pathSet = new Set(policy.paths ?? [])
  const retained = new Set(preShown.filter((file) => pathSet.has(file)))
  const keptLen = clipped.text === fullText ? fullText.length : clipped.text.length - 1
  for (const [file, , end] of inputSpans) {
    if (end <= keptLen && pathSet.has(file)) {
      retained.add(file)
    }
  }
  return retained.size
}

// Clip formatted policy `why` text while keeping any compact `(shown; more)` count exact for the retained inputs.
export function clipPolicyWhyWithCount(policy, built, maxChars, preShown = []) {
  let text = built.text
  let refs = built.refs
  let inputSpans = built.inputSpans
  let clipped = clipWithRefs(text, maxChars, refs)
  const total = policy.paths?.length ?? 0
  if (total === 0 || !Array.isArray(inputSpans)) {
    return clipped
  }
  for (let pass = 0; pass < 3; pass += 1) {
    const match = COMPACT_POLICY_INPUT_COUNT.exec(text)
    if (!match) {
      break
    }
    const shown = retainedPolicyInputs(policy, text, clipped, inputSpans, preShown)
    const replacement = `${match[1]} ${total} changed input(s) (${shown} shown; ${Math.max(0, total - shown)} more)`
    if (replacement === match[0]) {
      break
    }
    const delta = replacement.length - match[0].length
    const shiftAt = (pos) => (pos >= match[0].length ? pos + delta : pos)
    text = `${replacement}${text.slice(match[0].length)}`
    refs = refs.map(([id, fullPath, s, e]) => [id, fullPath, shiftAt(s), shiftAt(e)])
    inputSpans = inputSpans.map(([file, s, e]) => [file, shiftAt(s), shiftAt(e)])
    clipped = clipWithRefs(text, maxChars, refs)
  }
  return clipped
}

export function formatPolicyWhy(policy, registry, maxPathChars = 60, assignedIds) {
  const { text, refs } = formatPolicyWhyWithRefs(
    policy,
    maxPathChars,
    seedRunIds(assignedIds, registry),
    registry
  )
  refs.forEach(([id, fullPath]) => registry?.set(id, fullPath))
  return text
}
