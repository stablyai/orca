import {
  countEdgeChar,
  M_BLOCKED,
  M_PRESERVED,
  M_STRONG,
  PART_BREAK,
  PART_CLOSE_DELIM,
  PART_OPEN_DELIM,
  PART_PLAIN,
  trimPartRangeEdges
} from './html-emphasis-delimiter'

export type InlineLineBreaks = 'newline' | 'cell' | 'item'
export type MarkKind = 'strong' | 'em' | 'strike'

export const LINE_BREAK_TAG = '<br />'

// Compact internal state keys keep esbuild output small inside the mobile web eager bundle.
export type InlineRunState = {
  readonly b: InlineLineBreaks
  readonly p: string[]
  readonly k: number[]
  m: number[] | null
  pu: boolean
  code: string
  text: string
  ws: string
  em: boolean
  pb: boolean
  pk: boolean
  hu: boolean
  ud: number
  sd: number
  mk: MarkKind | null
  fi: number
  li: number
  bi: number
  bo: boolean
}

// Amortized O(1) trailing backslash parity check so thousands of empty marks never rescan prior backslashes.
export function hasOddTrailingBackslashCached(s: InlineRunState): boolean {
  const len = s.p.length
  if (len === s.bi) {
    return s.bo
  }
  let run = 0
  let reachedBase = true
  for (let i = len - 1; i >= s.bi; i--) {
    const p = s.p[i]!
    if (!p) {
      continue
    }
    const r = countEdgeChar(p, 92 /* \ */, true)
    run += r
    if (r < p.length) {
      reachedBase = false
      break
    }
  }
  const odd = (run + (reachedBase && s.bo ? 1 : 0)) % 2 === 1
  s.bi = len
  s.bo = odd
  return odd
}

export function markKindFor(node: Node): MarkKind | null {
  if (!(node instanceof Element)) {
    return null
  }
  const tag = node.tagName.toLowerCase()
  return tag === 'strong' || tag === 'b'
    ? 'strong'
    : tag === 'em' || tag === 'i'
      ? 'em'
      : tag === 's' || tag === 'del' || tag === 'strike'
        ? 'strike'
        : null
}

export function pushRunChunk(s: InlineRunState, chunk: string, kind: number): void {
  if (!chunk) {
    return
  }
  const idx = s.p.length
  s.p.push(chunk)
  s.k.push(kind)
  if (kind !== PART_OPEN_DELIM && kind !== PART_CLOSE_DELIM) {
    if (s.fi === -1) {
      s.fi = idx
    }
    s.li = idx
  }
}

export function emitRunChunk(
  s: InlineRunState,
  markdown: string,
  block: boolean,
  endsWithBreak: boolean,
  kind: number
): void {
  if (block || s.pb) {
    if (s.em && !s.pk) {
      pushRunChunk(s, LINE_BREAK_TAG, PART_BREAK)
    }
  } else if (s.ws) {
    pushRunChunk(s, s.ws, PART_PLAIN)
  }
  s.ws = ''
  pushRunChunk(s, markdown, kind)
  s.em = true
  s.pb = block
  s.pk = endsWithBreak
}

// Emits a single mark in-place into `s.p` so nested/empty marks stay strictly O(N).
export function emitInlineMark(
  s: InlineRunState,
  kind: MarkKind,
  underAttr: string | null,
  element: Element,
  flushPending: (s: InlineRunState) => void,
  visitChildren: (s: InlineRunState, nodes: Iterable<Node>) => void,
  endsWithBreak: (node: Node) => boolean
): void {
  flushPending(s)
  const prevBlock = s.pb
  const prevEmitted = s.em
  const prevBreak = s.pk
  const outerWs = s.ws
  const savedUnder = s.hu
  const savedMarkKind = s.mk
  const savedFirst = s.fi
  const savedLast = s.li
  const savedBsIdx = s.bi
  const savedBsOdd = s.bo
  const strong = kind === 'strong'
  const expectedUnder = kind === 'strike' ? null : strong ? '__' : '_'
  const preservedUnder = expectedUnder !== null && underAttr === expectedUnder
  const oddBsBefore =
    !outerWs &&
    !(prevBlock && prevEmitted && !prevBreak) &&
    kind !== 'strike' &&
    hasOddTrailingBackslashCached(s)

  const preIdx = s.p.length
  s.p.push('', preservedUnder ? expectedUnder : '')
  s.k.push(PART_PLAIN, PART_OPEN_DELIM)
  const openIdx = preIdx + 1

  s.ws = ''
  s.pb = false
  s.hu = false
  s.fi = s.li = -1
  s.mk = kind
  if (preservedUnder) {
    s.ud++
  } else if (kind !== 'strike') {
    s.sd++
  }

  visitChildren(s, element.childNodes)
  flushPending(s)
  if (s.ws) {
    pushRunChunk(s, s.ws, PART_PLAIN)
    s.ws = ''
  }

  if (preservedUnder) {
    s.ud--
  } else if (kind !== 'strike') {
    s.sd--
  }
  const innerUnder = s.hu
  const innerFirst = s.fi
  const innerLast = s.li
  s.hu = savedUnder || innerUnder
  s.mk = savedMarkKind

  const [lead, trail, firstBodyIdx, lastBodyIdx] = trimPartRangeEdges(
    s.p,
    openIdx + 1,
    s.p.length,
    s.b === 'newline' ? null : LINE_BREAK_TAG
  )
  if (firstBodyIdx === -1) {
    if (!lead) {
      s.p.length = s.k.length = preIdx
      s.ws = outerWs
      s.pb = prevBlock
      s.fi = savedFirst
      s.li = savedLast
      s.bi = savedBsIdx
      s.bo = savedBsOdd
      return
    }
    const prefix = prevBlock && prevEmitted && !prevBreak ? LINE_BREAK_TAG : outerWs
    s.p[preIdx] = prefix + lead
    s.p.length = s.k.length = preIdx + 1
    s.bi = Math.min(savedBsIdx, preIdx)
    s.bo = savedBsOdd
    s.fi = savedFirst !== -1 ? savedFirst : preIdx
    s.li = preIdx
    s.em = true
    s.pb = false
    s.pk = s.b === 'item' && endsWithBreak(element)
    return
  }

  const delim = kind === 'strike' ? '~~' : preservedUnder ? expectedUnder : strong ? '**' : '*'
  const blockSep = prevBlock && prevEmitted && !prevBreak ? LINE_BREAK_TAG : ''
  const needsBsEscape = !blockSep && !outerWs && !lead && oddBsBefore
  if (blockSep && !lead) {
    s.p[preIdx] = blockSep
    s.k[preIdx] = PART_BREAK
  } else {
    s.p[preIdx] = needsBsEscape ? '\\' : `${blockSep || outerWs}${lead}`
    s.k[preIdx] = needsBsEscape ? PART_OPEN_DELIM : PART_PLAIN
  }
  s.p[openIdx] = delim
  s.bi = Math.min(s.bi, preIdx)

  if (kind !== 'strike') {
    let run = 0
    for (let k = lastBodyIdx; k >= firstBodyIdx; k--) {
      const p = s.p[k]!
      if (!p) {
        continue
      }
      const r = countEdgeChar(p, 92 /* \ */, true)
      run += r
      if (r < p.length) {
        break
      }
    }
    if (run % 2 === 1) {
      s.p[lastBodyIdx] = `${s.p[lastBodyIdx]!.slice(0, -1)}&#92;`
    }
  }

  const closeIdx = s.p.length
  pushRunChunk(s, delim, PART_CLOSE_DELIM)
  if (trail) {
    pushRunChunk(s, trail, PART_PLAIN)
  }

  const firstIdx = innerFirst !== -1 && s.p[innerFirst] ? innerFirst : firstBodyIdx
  const lastIdx = innerLast !== -1 && s.p[innerLast] ? innerLast : lastBodyIdx
  s.fi = savedFirst !== -1 ? savedFirst : firstIdx
  s.li = trail ? s.p.length - 1 : lastIdx
  if (preservedUnder) {
    s.pu = true
  }
  const flags =
    (strong ? M_STRONG : 0) |
    (preservedUnder ? M_PRESERVED : 0) |
    (preservedUnder && innerUnder ? M_BLOCKED : 0)
  ;(s.m ??= []).push(openIdx, closeIdx, flags, firstIdx, lastIdx)
  s.em = true
  s.pb = false
  s.pk = s.b === 'item' && endsWithBreak(element)
}
