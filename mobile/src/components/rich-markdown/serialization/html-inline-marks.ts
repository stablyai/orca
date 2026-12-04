import {
  countTrailingBackslashes,
  PART_BREAK,
  PART_CLOSE_DELIM,
  PART_OPEN_DELIM,
  PART_PLAIN,
  trimPartRangeEdges,
  type EmittedMark
} from './html-emphasis-delimiter'

export type InlineLineBreaks = 'newline' | 'cell' | 'item'
export type MarkKind = 'strong' | 'em' | 'strike'

export const LINE_BREAK_TAG = '<br />'

export type InlineRunState = {
  readonly breaks: InlineLineBreaks
  readonly parts: string[]
  readonly partKinds: number[]
  marks: EmittedMark[] | null
  hasPreservedUnder: boolean
  code: string
  text: string
  whitespace: string
  emitted: boolean
  previousBlock: boolean
  previousEndsWithBreak: boolean
  hasUnescapedUnder: boolean
  insidePreservedUnder: number
  insideStarDepth: number
  currentMarkKind: MarkKind | null
  firstContentIdx: number
  lastContentIdx: number
  bsCheckedIdx: number
  bsCheckedOdd: boolean
}

// Amortized O(1) trailing backslash parity check so thousands of empty marks never rescan prior backslashes.
export function hasOddTrailingBackslashCached(state: InlineRunState): boolean {
  const len = state.parts.length
  if (len === state.bsCheckedIdx) {
    return state.bsCheckedOdd
  }
  let run = 0
  let reachedBase = true
  for (let i = len - 1; i >= state.bsCheckedIdx; i--) {
    const p = state.parts[i]!
    if (!p) {
      continue
    }
    const r = countTrailingBackslashes(p)
    run += r
    if (r < p.length) {
      reachedBase = false
      break
    }
  }
  const odd = (run + (reachedBase && state.bsCheckedOdd ? 1 : 0)) % 2 === 1
  state.bsCheckedIdx = len
  state.bsCheckedOdd = odd
  return odd
}

export function markKindFor(node: Node): MarkKind | null {
  if (!(node instanceof Element)) {
    return null
  }
  const tag = node.tagName.toLowerCase()
  if (tag === 'strong' || tag === 'b') {
    return 'strong'
  }
  if (tag === 'em' || tag === 'i') {
    return 'em'
  }
  return tag === 's' || tag === 'del' || tag === 'strike' ? 'strike' : null
}

export function pushRunChunk(state: InlineRunState, chunk: string, kind: number): void {
  if (!chunk) {
    return
  }
  const idx = state.parts.length
  state.parts.push(chunk)
  state.partKinds.push(kind)
  if (kind !== PART_OPEN_DELIM && kind !== PART_CLOSE_DELIM) {
    if (state.firstContentIdx === -1) {
      state.firstContentIdx = idx
    }
    state.lastContentIdx = idx
  }
}

export function emitRunChunk(
  state: InlineRunState,
  markdown: string,
  block: boolean,
  endsWithBreak: boolean,
  kind: number
): void {
  if (block || state.previousBlock) {
    if (state.emitted && !state.previousEndsWithBreak) {
      pushRunChunk(state, LINE_BREAK_TAG, PART_BREAK)
    }
  } else if (state.whitespace) {
    pushRunChunk(state, state.whitespace, PART_PLAIN)
  }
  state.whitespace = ''
  pushRunChunk(state, markdown, kind)
  state.emitted = true
  state.previousBlock = block
  state.previousEndsWithBreak = endsWithBreak
}

// Emits a single mark in-place into `state.parts` so nested/empty marks stay strictly O(N).
export function emitInlineMark(
  state: InlineRunState,
  kind: MarkKind,
  underAttr: string | null,
  element: Element,
  flushPending: (state: InlineRunState) => void,
  visitChildren: (state: InlineRunState, nodes: Iterable<Node>) => void,
  endsWithBreak: (node: Node) => boolean
): void {
  flushPending(state)
  const prevBlock = state.previousBlock
  const prevEmitted = state.emitted
  const prevEndsWithBreak = state.previousEndsWithBreak
  const outerWs = state.whitespace
  const savedUnder = state.hasUnescapedUnder
  const savedMarkKind = state.currentMarkKind
  const savedFirstIdx = state.firstContentIdx
  const savedLastIdx = state.lastContentIdx
  const strong = kind === 'strong'
  const expectedUnder = kind === 'strike' ? null : strong ? '__' : '_'
  const preservedUnder = expectedUnder !== null && underAttr === expectedUnder
  const oddBsBefore =
    !outerWs &&
    !(prevBlock && prevEmitted && !prevEndsWithBreak) &&
    kind !== 'strike' &&
    hasOddTrailingBackslashCached(state)

  const preIdx = state.parts.length
  state.parts.push('', preservedUnder ? expectedUnder : '')
  state.partKinds.push(PART_PLAIN, PART_OPEN_DELIM)
  const openIdx = preIdx + 1
  const bodyStart = openIdx + 1

  state.whitespace = ''
  state.previousBlock = false
  state.hasUnescapedUnder = false
  state.firstContentIdx = -1
  state.lastContentIdx = -1
  state.currentMarkKind = kind
  if (preservedUnder) {
    state.insidePreservedUnder++
  } else if (kind !== 'strike') {
    state.insideStarDepth++
  }

  visitChildren(state, element.childNodes)
  flushPending(state)
  if (state.whitespace) {
    pushRunChunk(state, state.whitespace, PART_PLAIN)
    state.whitespace = ''
  }

  if (preservedUnder) {
    state.insidePreservedUnder--
  } else if (kind !== 'strike') {
    state.insideStarDepth--
  }
  const innerUnder = state.hasUnescapedUnder
  const innerFirstIdx = state.firstContentIdx
  const innerLastIdx = state.lastContentIdx
  state.hasUnescapedUnder = savedUnder || innerUnder
  state.currentMarkKind = savedMarkKind

  const bodyEnd = state.parts.length
  const { lead, trail, firstBodyIdx, lastBodyIdx } = trimPartRangeEdges(
    state.parts,
    bodyStart,
    bodyEnd,
    state.breaks === 'newline' ? null : LINE_BREAK_TAG
  )
  if (firstBodyIdx === -1) {
    if (!lead) {
      // Truly empty mark: pop placeholder slots and leave surrounding block/whitespace state untouched.
      state.parts.length = preIdx
      state.partKinds.length = preIdx
      state.whitespace = outerWs
      state.previousBlock = prevBlock
      state.firstContentIdx = savedFirstIdx
      state.lastContentIdx = savedLastIdx
      return
    }
    const prefix = prevBlock && prevEmitted && !prevEndsWithBreak ? LINE_BREAK_TAG : outerWs
    state.parts[preIdx] = prefix + lead
    state.parts[openIdx] = ''
    state.bsCheckedIdx = Math.min(state.bsCheckedIdx, preIdx)
    state.firstContentIdx = savedFirstIdx !== -1 ? savedFirstIdx : preIdx
    state.lastContentIdx = preIdx
    state.emitted = true
    state.previousBlock = false
    state.previousEndsWithBreak = state.breaks === 'item' && endsWithBreak(element)
    return
  }

  const delim = kind === 'strike' ? '~~' : preservedUnder ? expectedUnder : strong ? '**' : '*'
  const blockSep = prevBlock && prevEmitted && !prevEndsWithBreak ? LINE_BREAK_TAG : ''
  const needsBsEscape = !blockSep && !outerWs && !lead && oddBsBefore
  if (blockSep && !lead) {
    state.parts[preIdx] = blockSep
    state.partKinds[preIdx] = PART_BREAK
  } else {
    state.parts[preIdx] = needsBsEscape ? '\\' : `${blockSep || outerWs}${lead}`
    state.partKinds[preIdx] = needsBsEscape ? PART_OPEN_DELIM : PART_PLAIN
  }
  state.parts[openIdx] = delim
  state.bsCheckedIdx = Math.min(state.bsCheckedIdx, preIdx)

  if (kind !== 'strike') {
    let run = 0
    for (let k = lastBodyIdx; k >= firstBodyIdx; k--) {
      const p = state.parts[k]!
      if (!p) {
        continue
      }
      const r = countTrailingBackslashes(p)
      run += r
      if (r < p.length) {
        break
      }
    }
    if (run % 2 === 1) {
      const lastPart = state.parts[lastBodyIdx]!
      state.parts[lastBodyIdx] = `${lastPart.slice(0, -1)}&#92;`
    }
  }

  const closeIdx = state.parts.length
  pushRunChunk(state, delim, PART_CLOSE_DELIM)
  if (trail) {
    pushRunChunk(state, trail, PART_PLAIN)
  }

  // Advance first/last content indices if edge trimming cleared the original edge part.
  let firstIdx = innerFirstIdx
  if (firstIdx !== -1 && !state.parts[firstIdx]) {
    firstIdx = firstBodyIdx
  }
  let lastIdx = innerLastIdx
  if (lastIdx !== -1 && !state.parts[lastIdx]) {
    lastIdx = lastBodyIdx
  }
  state.firstContentIdx = savedFirstIdx !== -1 ? savedFirstIdx : firstIdx
  state.lastContentIdx = trail ? state.parts.length - 1 : lastIdx
  if (preservedUnder) {
    state.hasPreservedUnder = true
  }
  state.marks ??= []
  state.marks.push({
    openIdx,
    closeIdx,
    kind,
    preservedUnder,
    blocked: preservedUnder && innerUnder,
    firstContentIdx: firstIdx,
    lastContentIdx: lastIdx
  })
  state.emitted = true
  state.previousBlock = false
  state.previousEndsWithBreak = state.breaks === 'item' && endsWithBreak(element)
}
