import { sep } from 'node:path'

export function joinLeafPath(dir: string, leaf: string): string {
  const len = dir.length
  if (len === 0) {
    return leaf
  }
  const last = dir.charCodeAt(len - 1)
  if (last === 0x2f || (sep === '\\' && last === 0x5c)) {
    return `${dir}${leaf}`
  }
  return `${dir}${sep}${leaf}`
}

function isAsciiWhitespace(b: number): boolean {
  return b === 0x20 || (b >= 0x09 && b <= 0x0d)
}

/** Decode a UTF-8 Buffer with JS `.trim()` semantics without allocating an untrimmed string first. */
export function decodeTrimmedUtf8Buffer(buf: Buffer): string {
  let start = 0
  let end = buf.length
  while (start < end && isAsciiWhitespace(buf[start])) {
    start += 1
  }
  while (end > start && isAsciiWhitespace(buf[end - 1])) {
    end -= 1
  }
  if (start === end) {
    return ''
  }
  const text = buf.toString('utf8', start, end)
  return buf[start] >= 0x80 || buf[end - 1] >= 0x80 ? text.trim() : text
}

const REFS_HEADS_PREFIX = Buffer.from('refs/heads/', 'ascii')

function bufferStartsWithAt(buf: Buffer, offset: number, end: number, prefix: Buffer): boolean {
  const len = prefix.length
  if (end - offset < len) {
    return false
  }
  for (let i = 0; i < len; i += 1) {
    if (buf[offset + i] !== prefix[i]) {
      return false
    }
  }
  return true
}

export type PackedRefsLookup = {
  get(ref: string): string | undefined
}

const EMPTY_PACKED_REFS_LOOKUP: PackedRefsLookup = {
  get: () => undefined
}

export function emptyPackedRefsLookup(): PackedRefsLookup {
  return EMPTY_PACKED_REFS_LOOKUP
}

/** Calls `visit` with the byte ranges of each `<oid> <ref>` line whose ref is `wanted`, or only starts with it. */
function forEachPackedRef(
  buf: Buffer,
  wanted: Buffer,
  match: 'whole' | 'start',
  visit: (oidStart: number, oidEnd: number, refStart: number, refEnd: number) => void
): void {
  const len = buf.length
  let lineStart = 0
  while (lineStart < len && isAsciiWhitespace(buf[lineStart])) {
    lineStart += 1
  }
  while (lineStart < len) {
    const nextNewline = buf.indexOf(0x0a, lineStart)
    const lineEnd = nextNewline === -1 ? len : nextNewline
    const firstByte = buf[lineStart]
    // Skip empty lines, '#' (0x23) comment lines and '^' (0x5e) peeled-tag lines.
    if (lineEnd > lineStart && firstByte !== 0x23 && firstByte !== 0x5e) {
      const separator = buf.indexOf(0x20, lineStart)
      if (separator > lineStart && separator < lineEnd) {
        let refStart = separator + 1
        let refEnd = lineEnd
        while (refStart < refEnd && buf[refStart] <= 0x20) {
          refStart += 1
        }
        while (refEnd > refStart && buf[refEnd - 1] <= 0x20) {
          refEnd -= 1
        }
        if (
          (match === 'start' || refEnd - refStart === wanted.length) &&
          bufferStartsWithAt(buf, refStart, refEnd, wanted)
        ) {
          visit(lineStart, separator, refStart, refEnd)
        }
      }
    }
    lineStart = nextNewline === -1 ? len : nextNewline + 1
  }
}

function findPackedRef(buf: Buffer, targetRef: string): string | undefined {
  let matchedOid: string | undefined
  forEachPackedRef(buf, Buffer.from(targetRef, 'utf8'), 'whole', (oidStart, oidEnd) => {
    matchedOid = buf.toString('utf8', oidStart, oidEnd)
  })
  return matchedOid
}

const PACK_REFS_HEADER_PREFIX = '# pack-refs with:'
const isAuxiliaryLine = (b: number): boolean => b === 0x5e || b === 0x23 || b === 0x0a || b === 0x0d

function parsePackedRefsHeader(buf: Buffer): { dataStart: number; sorted: boolean } {
  let pos = 0
  let sorted = false
  while (pos < buf.length) {
    const nl = buf.indexOf(0x0a, pos)
    const lineEnd = nl === -1 ? buf.length : nl
    let start = pos
    while (start < lineEnd && isAsciiWhitespace(buf[start])) {
      start += 1
    }
    if (start < lineEnd) {
      if (buf[start] !== 0x23) {
        return { dataStart: pos, sorted: sorted && start === pos }
      }
      const header = buf.toString('utf8', start, lineEnd)
      if (
        header.startsWith(PACK_REFS_HEADER_PREFIX) &&
        header.slice(PACK_REFS_HEADER_PREFIX.length).trim().split(/\s+/).includes('sorted')
      ) {
        sorted = true
      }
    }
    pos = nl === -1 ? buf.length : nl + 1
  }
  return { dataStart: buf.length, sorted }
}

function nextPackedRefLineStart(buf: Buffer, pos: number, limit: number): number {
  let cur = pos
  while (cur < limit && isAuxiliaryLine(buf[cur])) {
    const nl = buf.indexOf(0x0a, cur)
    cur = nl === -1 || nl >= limit ? limit : nl + 1
  }
  return cur
}

function binarySearchPackedRef(
  buf: Buffer,
  dataStart: number,
  targetRef: string
): string | undefined {
  const target = Buffer.from(targetRef, 'utf8')
  let lo = nextPackedRefLineStart(buf, dataStart, buf.length)
  let hi = buf.length
  while (lo < hi) {
    const mid = lo + ((hi - lo) >>> 1)
    let lineStart = mid > lo ? Math.max(lo, buf.lastIndexOf(0x0a, mid - 1) + 1) : lo
    while (lineStart > lo && isAuxiliaryLine(buf[lineStart])) {
      lineStart = lineStart - 1 > lo ? Math.max(lo, buf.lastIndexOf(0x0a, lineStart - 2) + 1) : lo
    }
    const nl = buf.indexOf(0x0a, lineStart)
    const lineEnd = nl === -1 || nl > hi ? hi : nl
    const separator = buf.indexOf(0x20, lineStart)
    if (separator <= lineStart || separator >= lineEnd) {
      return findPackedRef(buf, targetRef)
    }
    let refStart = separator + 1
    let refEnd = lineEnd
    while (refStart < refEnd && buf[refStart] <= 0x20) {
      refStart += 1
    }
    while (refEnd > refStart && buf[refEnd - 1] <= 0x20) {
      refEnd -= 1
    }
    const cmp = buf.compare(target, 0, target.length, refStart, refEnd)
    if (cmp === 0) {
      return buf.toString('utf8', lineStart, separator)
    }
    if (cmp < 0) {
      lo = nextPackedRefLineStart(buf, lineEnd < hi ? lineEnd + 1 : hi, hi)
      continue
    }
    if (lineStart === lo) {
      return undefined
    }
    hi = lineStart
  }
  return undefined
}

/** Lookup exact ref names in `packed-refs` via O(log N) binary search when sorted, else scan. */
export function createExactPackedRefsLookup(buf: Buffer): PackedRefsLookup {
  const { dataStart, sorted } = parsePackedRefsHeader(buf)
  return sorted
    ? { get: (ref) => binarySearchPackedRef(buf, dataStart, ref) }
    : { get: (ref) => findPackedRef(buf, ref) }
}

/**
 * Build a packed-refs lookup optimized for worktree HEAD resolution: indexes only `refs/heads/*`
 * in a single pass (skipping tens of thousands of remote/tag refs) and scans on demand for any
 * other ref namespace.
 */
export function createPackedRefsLookup(buf: Buffer): PackedRefsLookup {
  const heads = new Map<string, string>()
  forEachPackedRef(buf, REFS_HEADS_PREFIX, 'start', (oidStart, oidEnd, refStart, refEnd) => {
    heads.set(buf.toString('utf8', refStart, refEnd), buf.toString('utf8', oidStart, oidEnd))
  })
  let otherRefsCache: Map<string, string | undefined> | undefined
  return {
    get(ref: string): string | undefined {
      if (ref.startsWith('refs/heads/')) {
        return heads.get(ref)
      }
      if (otherRefsCache?.has(ref)) {
        return otherRefsCache.get(ref)
      }
      const oid = findPackedRef(buf, ref)
      ;(otherRefsCache ??= new Map()).set(ref, oid)
      return oid
    }
  }
}

// Repo-authored ref names must reject Windows separators/drive syntax before joining filesystem paths.
export function isSafeRefName(ref: string): boolean {
  const len = ref.length
  if (len === 0 || ref.includes('\\') || ref.includes(':')) {
    return false
  }
  let start = 0
  while (start <= len) {
    const slash = ref.indexOf('/', start)
    const end = slash === -1 ? len : slash
    const partLen = end - start
    if (
      partLen === 0 ||
      (partLen === 2 && ref.charCodeAt(start) === 46 && ref.charCodeAt(start + 1) === 46)
    ) {
      return false
    }
    if (slash === -1) {
      break
    }
    start = slash + 1
  }
  return true
}
