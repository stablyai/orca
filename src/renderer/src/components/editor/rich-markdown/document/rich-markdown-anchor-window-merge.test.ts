import { describe, expect, it } from 'vitest'
import { mergeLargeHunkWithAnchors } from './rich-markdown-anchor-window-merge'
import type { BaseEdit } from './rich-markdown-three-way-merge'

function applyCluster(baseSlice: string, edits: BaseEdit<string>[], baseOffset: number): string {
  let out = ''
  let pos = 0
  for (const edit of edits) {
    const relStart = edit.start - baseOffset
    const relEnd = edit.end - baseOffset
    out += baseSlice.slice(pos, relStart) + edit.replacement
    pos = relEnd
  }
  return out + baseSlice.slice(pos)
}

describe('mergeLargeHunkWithAnchors', () => {
  it('absorbs subsequent edit when right anchor overruns past next.end without duplicating tail', () => {
    const prefix = `${'a'.repeat(40)}LEFT_ANCHOR_0001${'b'.repeat(44)}`
    const edit0Target = 'OLD0'
    const mid = `${'m'.repeat(180)}REPEATED_16_CHAR`
    const edit1Target = 'OLD1'
    const postEdit1 = 'XXXXSHARED_ANCHOR_16'
    const tail = 'TAIL_CONTENT_END_0123456789_REPEATED_16_CHAR_END'

    const base = `${prefix}${edit0Target}${mid}${edit1Target}${postEdit1}${tail}`
    const edit0Start = prefix.length
    const edit0End = edit0Start + edit0Target.length
    const edit1Start = edit0End + mid.length
    const edit1End = edit1Start + edit1Target.length

    // ours modifies across [edit0.end .. edit1.end] so no anchor exists before postEdit1
    const ours = `${prefix}${edit0Target}${'X'.repeat(40)}${postEdit1}${tail}`
    const theirsEdits: BaseEdit<string>[] = [
      { start: edit0Start, end: edit0End, replacement: 'NEW0' },
      { start: edit1Start, end: edit1End, replacement: 'NEW1' }
    ]

    const result = mergeLargeHunkWithAnchors(
      base,
      ours,
      theirsEdits,
      applyCluster,
      (_b, _o, t) => t
    )

    expect(result).not.toBeNull()
    expect(result).toContain('NEW0')
    expect(result).toContain('NEW1')
    expect(result).not.toContain('OLD0')
    expect(result).not.toContain('OLD1')
    expect(result!.split('TAIL_CONTENT_END_0123456789').length - 1).toBe(1)
  })

  it('continues scanning past next.end when right anchor lands inside next', () => {
    const prefix = `${'a'.repeat(40)}LEFT_ANCHOR_0002${'b'.repeat(44)}`
    const edit0Target = 'OLD0'
    const mid = 'm'.repeat(196)
    const edit1Target = `${'z'.repeat(12)}INSIDE_NEXT_ANCH${'z'.repeat(32)}`
    const postEdit1 = 'YYYYAFTER_NEXT_ANCH1_TAIL'

    const base = `${prefix}${edit0Target}${mid}${edit1Target}${postEdit1}`
    const edit0Start = prefix.length
    const edit0End = edit0Start + edit0Target.length
    const edit1Start = edit0End + mid.length
    const edit1End = edit1Start + edit1Target.length

    // ours modifies mid and the start of edit1, leaving INSIDE_NEXT_ANCH intact inside edit1
    const ours = `${prefix}${edit0Target}${'X'.repeat(30)}${edit1Target.slice(10)}${postEdit1}`
    const theirsEdits: BaseEdit<string>[] = [
      { start: edit0Start, end: edit0End, replacement: 'NEW0' },
      { start: edit1Start, end: edit1End, replacement: 'NEW1' }
    ]

    const result = mergeLargeHunkWithAnchors(
      base,
      ours,
      theirsEdits,
      applyCluster,
      (_b, _o, t) => t
    )

    expect(result).not.toBeNull()
    expect(result).toContain('NEW0')
    expect(result).toContain('NEW1')
    expect(result).not.toContain('INSIDE_NEXT_ANCH')
    expect(result).toBe(`${prefix}NEW0${mid}NEW1${postEdit1}`)
  })

  it('merges baseline disjoint edits cleanly', () => {
    const prefix = `${'a'.repeat(40)}LEFT_ANCHOR_0003${'b'.repeat(44)}`
    const edit0Target = 'OLD0'
    const mid = `MID_ANCHOR_00001${'m'.repeat(180)}LEFT_ANCHOR_0004`
    const edit1Target = 'OLD1'
    const suffix = 'RIGHT_ANCHOR_002_END'

    const base = `${prefix}${edit0Target}${mid}${edit1Target}${suffix}`
    const edit0Start = prefix.length
    const edit0End = edit0Start + edit0Target.length
    const edit1Start = edit0End + mid.length
    const edit1End = edit1Start + edit1Target.length

    const ours = base
    const theirsEdits: BaseEdit<string>[] = [
      { start: edit0Start, end: edit0End, replacement: 'NEW0' },
      { start: edit1Start, end: edit1End, replacement: 'NEW1' }
    ]

    const result = mergeLargeHunkWithAnchors(
      base,
      ours,
      theirsEdits,
      applyCluster,
      (_b, _o, t) => t
    )

    expect(result).toBe(`${prefix}NEW0${mid}NEW1${suffix}`)
  })

  it('returns null safely when a left anchor overlaps the prior window in base coordinates', () => {
    const prefix = `${'a'.repeat(40)}LEFT_ANCHOR_0005${'b'.repeat(44)}`
    const edit0Target = 'OLD0'
    const mid = `${'X'.repeat(128)}BOUNDARY_ANCHOR_`
    const edit1Target = 'OLD1'
    const suffix = 'RIGHT_ANCHOR_003_END'

    const base = `${prefix}${edit0Target}${mid}${edit1Target}${suffix}`
    const edit0Start = prefix.length
    const edit0End = edit0Start + edit0Target.length
    const edit1Start = edit0End + mid.length
    const edit1End = edit1Start + edit1Target.length

    // ours modifies the first 128 chars of mid so rightAnchor of edit0 lands at BOUNDARY_ANCHOR_
    // ending exactly at edit1Start; a second BOUNDARY_ANCHOR_ after edit1Target lets edit1's
    // leftAnchor resolve at oursIdx >= oursCursor while still overlapping window 0 in base coordinates
    const ours = `${prefix}${edit0Target}${'Y'.repeat(128)}BOUNDARY_ANCHOR_${edit1Target}BOUNDARY_ANCHOR_${suffix}`
    const theirsEdits: BaseEdit<string>[] = [
      { start: edit0Start, end: edit0End, replacement: 'NEW0' },
      { start: edit1Start, end: edit1End, replacement: 'NEW1' }
    ]

    const result = mergeLargeHunkWithAnchors(
      base,
      ours,
      theirsEdits,
      applyCluster,
      (_b, _o, t) => t
    )

    expect(result).toBeNull()
  })
})
