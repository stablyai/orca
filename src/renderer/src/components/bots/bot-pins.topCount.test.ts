import { describe, expect, it } from 'vitest'
import { arrangePins, visibleTopCount } from './sidebar/ordering/bot-pins'

type Row = { id: string; kind: 'bot' }
const row = (id: string): Row => ({ id, kind: 'bot' })

const pins = (keys: string[]) => ({ keys, folded: false })

describe('visibleTopCount — pinned boundary on the filtered rows (CR4-3)', () => {
  it('unfiltered: equals the pinned top count (every pinned row sits first)', () => {
    const arranged = arrangePins([row('a'), row('b'), row('c')], [row('a'), row('b'), row('c')], pins(['b']))!
    expect(arranged.rows.map((r) => r.id)).toEqual(['b', 'a', 'c'])
    expect(visibleTopCount(arranged.visible, arranged.topIds)).toBe(1)
  })

  it('filtered: a pinned idle bot is dropped, so the boundary shrinks to the pinned rows still shown', () => {
    const arranged = arrangePins([row('a'), row('b'), row('c')], [row('a'), row('b'), row('c')], pins(['b', 'c']))!
    // Unfiltered pinned boundary: b and c lead the list.
    expect(visibleTopCount(arranged.visible, arranged.topIds), 'unfiltered pinned boundary').toBe(2)
    // G filter keeps only the working bot 'b' (pinned 'c' is idle and dropped): visible = [b].
    const filtered = arranged.visible.filter((r) => r.id !== 'c')
    expect(visibleTopCount(filtered, arranged.topIds)).toBe(1)
  })

  it('filtered: a pinned row dropped and a loose row leading means no gap before the folder rows', () => {
    const arranged = arrangePins([row('a'), row('b'), row('c')], [row('a'), row('b'), row('c')], pins(['b']))!
    // Only 'a' (loose) and 'c' survive: pinned 'b' is gone, so the pinned block is empty.
    const filtered = arranged.visible.filter((r) => r.id !== 'b')
    expect(filtered.map((r) => r.id)).toEqual(['a', 'c'])
    expect(visibleTopCount(filtered, arranged.topIds)).toBe(0)
  })

  it('no pins: boundary is 0 for both unfiltered and filtered rows', () => {
    expect(visibleTopCount([row('a'), row('b')], undefined)).toBe(0)
    expect(visibleTopCount([row('a')], new Set())).toBe(0)
  })
})
