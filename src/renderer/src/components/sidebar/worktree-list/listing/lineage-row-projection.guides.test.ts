import { describe, expect, it } from 'vitest'
import { buildLineageRowProjection, type LineageRail } from './lineage-row-projection'
import { lineageItemRow as item } from './lineage-row-projection.test-fixture'

function railXs(rail: LineageRail | null | undefined): number[] {
  const xs: number[] = []
  for (let node = rail; node; node = node.next) {
    xs.push(node.x)
  }
  return xs
}

describe('lineage row guides', () => {
  // root
  // ├ mid
  // │ ├ a
  // │ │ └ a1
  // │ └ b
  // └ sib
  // solo
  const rows = [
    item('root', 0),
    item('mid', 1),
    item('a', 2),
    item('a1', 3),
    item('b', 2),
    item('sib', 1),
    item('solo', 0)
  ]
  const { frames } = buildLineageRowProjection(rows, 'none', true)
  const guides = frames.map((frame) => frame.guides)
  const x = (index: number) => frames[index].left - 8

  it('leaves standalone rows without connectors', () => {
    expect(guides[6]).toBeNull()
  })

  it('drops a stem from each expanded parent toward its children', () => {
    expect(guides[0]).toEqual({ rails: null, branch: null, stem: x(1) })
    expect(guides[1]?.stem).toBe(x(2))
    expect(guides[2]?.stem).toBe(x(3))
    expect(guides[4]?.stem).toBeNull()
  })

  it('tees into children with later siblings and elbows into the last child', () => {
    expect(guides[1]?.branch).toMatchObject({ x: x(1), last: false })
    expect(guides[2]?.branch).toMatchObject({ x: x(2), last: false })
    expect(guides[4]?.branch).toMatchObject({ x: x(4), last: true })
    expect(guides[5]?.branch).toMatchObject({ x: x(5), last: true })
  })

  it('ends each elbow at the child card border', () => {
    expect(guides[1]?.branch?.to).toBe(frames[1].left + 5)
  })

  it('carries ancestor lines through rows nested under a non-last branch', () => {
    // a1 sits under a (has sibling b) under mid (has sibling sib).
    expect(railXs(guides[3]?.rails)).toEqual([x(2), x(1)])
    // b is mid's last child, but mid still has sibling sib below.
    expect(railXs(guides[4]?.rails)).toEqual([x(1)])
    expect(guides[5]?.rails).toBeNull()
  })

  it('aligns legacy guides with the narrower status dot', () => {
    const legacy = buildLineageRowProjection(rows, 'none', false).frames
    expect(legacy[1].guides?.branch?.x).toBe(legacy[1].left - 10)
  })

  it('omits parent stems and keeps a 4px child gap on v2 cards', () => {
    const laneless = buildLineageRowProjection(rows, 'none', true, false, { v2: true }).frames
    expect(laneless[0].guides).toEqual({ rails: null, branch: null, stem: null })
    expect(laneless[1].before).toBe(4)
    expect(laneless[1].right).toBe(laneless[0].right)
    expect(laneless[2].right).toBe(laneless[0].right)
    expect(laneless[1].guides).toEqual({
      rails: null,
      branch: { x: laneless[1].left - 8, to: laneless[1].left + 5, last: false },
      stem: null
    })
    expect(railXs(laneless[3].guides?.rails)).toEqual([laneless[2].left - 8, laneless[1].left - 8])
  })

  it('keeps a deep single-child chain free of rails', () => {
    const chain = Array.from({ length: 1_000 }, (_, depth) => item(`c${depth}`, depth))
    const chainFrames = buildLineageRowProjection(chain, 'none', true).frames
    expect(chainFrames.every((frame) => frame.guides?.rails === null)).toBe(true)
    expect(chainFrames.slice(1).every((frame) => frame.guides?.branch?.last)).toBe(true)
  })

  it('carries one rail per open ancestor on a deep branching tree', () => {
    const depth = 500
    const comb = [
      ...Array.from({ length: depth }, (_, d) => item(`c${d}`, d)),
      ...Array.from({ length: depth - 1 }, (_, i) => item(`l${depth - 1 - i}`, depth - 1 - i))
    ]
    const combFrames = buildLineageRowProjection(comb, 'none', true).frames
    expect(railXs(combFrames[depth - 1].guides?.rails)).toHaveLength(depth - 2)
  })
})
