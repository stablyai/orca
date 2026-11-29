import { describe, expect, it } from 'vitest'
import {
  PHONE_KEY_SIZE,
  phoneTerminalKeyRowsFor,
  phoneTerminalRowKeyIds,
  planPhoneTerminalKeyRows,
  type PhoneTerminalKeyId,
  type PhoneTerminalKeyRowsPlan
} from './phone-terminal-key-rows'

const ALWAYS_KEPT: PhoneTerminalKeyId[] = [
  'escape',
  'ctrl',
  'alt',
  'more',
  'arrowUp',
  'arrowDown',
  'paste',
  'enter'
]

function rowIds(plan: PhoneTerminalKeyRowsPlan): string[][] {
  return plan.rows.map((row) => [...row.ids])
}

// The narrowest the row can lay out: every key at its minimum plus the gaps and side margins.
function neededWidth(plan: PhoneTerminalKeyRowsPlan, row: number): number {
  const { ids, gap } = plan.rows[row]!
  return (
    ids.reduce((sum, id) => sum + plan.minWidths[id], 0) + gap * (ids.length - 1) + plan.inset * 2
  )
}

describe('planPhoneTerminalKeyRows', () => {
  it('shows both rows at full size on a 390 pt phone, with a wide Enter', () => {
    const plan = planPhoneTerminalKeyRows({ width: 390, fontScale: 1 })
    expect(rowIds(plan)).toEqual([
      ['escape', 'tab', 'ctrl', 'alt', 'backspace', 'more'],
      ['arrowLeft', 'arrowUp', 'arrowDown', 'arrowRight', 'paste', 'enter']
    ])
    expect(plan.rows.map((row) => row.gap)).toEqual([8, 8])
    expect(plan.inset).toBe(8)
    expect(plan.minWidths.enter).toBeGreaterThanOrEqual(60)
    expect(plan.overflow).toEqual([])
  })

  it('keeps every key on a 360 dp Android phone', () => {
    const plan = planPhoneTerminalKeyRows({ width: 360, fontScale: 1 })
    expect(plan.rows).toHaveLength(2)
    expect(plan.overflow).toEqual([])
    expect(neededWidth(plan, 0)).toBeLessThanOrEqual(360)
    expect(neededWidth(plan, 1)).toBeLessThanOrEqual(360)
  })

  it('tightens the gaps rather than the keys on a 320 pt phone', () => {
    const plan = planPhoneTerminalKeyRows({ width: 320, fontScale: 1 })
    expect(plan.overflow).toEqual([])
    expect(plan.inset).toBe(4)
    expect(plan.rows.map((row) => row.gap)).toEqual([4, 4])
    expect(Object.values(plan.minWidths).every((w) => w >= PHONE_KEY_SIZE)).toBe(true)
  })

  it('moves Tab and ← under ⋯ before shrinking keys when large text no longer fits', () => {
    const plan = planPhoneTerminalKeyRows({ width: 360, fontScale: 2 })
    expect(plan.overflow).toEqual(['tab', 'arrowLeft'])
    expect(rowIds(plan)).toEqual([
      ['escape', 'ctrl', 'alt', 'backspace', 'more'],
      ['arrowUp', 'arrowDown', 'arrowRight', 'paste', 'enter']
    ])
    expect(phoneTerminalRowKeyIds(plan).has('tab')).toBe(false)
  })

  it('caps label growth, so the largest accessibility sizes plan like 2×', () => {
    expect(planPhoneTerminalKeyRows({ width: 390, fontScale: 3.1 })).toEqual(
      planPhoneTerminalKeyRows({ width: 390, fontScale: 2 })
    )
  })

  it('puts every key on one line when a phone on its side has room', () => {
    const plan = planPhoneTerminalKeyRows({ width: 667, fontScale: 1 })
    expect(rowIds(plan)).toEqual([
      [
        'escape',
        'tab',
        'ctrl',
        'alt',
        'backspace',
        'more',
        'arrowLeft',
        'arrowUp',
        'arrowDown',
        'arrowRight',
        'paste',
        'enter'
      ]
    ])
    expect(plan.overflow).toEqual([])
  })

  it('keeps two rows on the widest phone held upright', () => {
    expect(planPhoneTerminalKeyRows({ width: 440, fontScale: 1 }).rows).toHaveLength(2)
  })

  it('never drops an always-kept key or lets a row outgrow the dock', () => {
    for (let width = 320; width <= 960; width += 7) {
      for (const fontScale of [1, 1.15, 1.35, 1.6, 2, 3]) {
        const plan = planPhoneTerminalKeyRows({ width, fontScale })
        const shown = phoneTerminalRowKeyIds(plan)
        for (const id of ALWAYS_KEPT) {
          expect(shown.has(id), `${id} at ${width}×${fontScale}`).toBe(true)
        }
        plan.rows.forEach((_, row) => {
          expect(neededWidth(plan, row), `row ${row} at ${width}×${fontScale}`).toBeLessThanOrEqual(
            width
          )
        })
        for (const id of plan.overflow) {
          expect(shown.has(id)).toBe(false)
        }
      }
    }
  })
})

describe('phoneTerminalKeyRowsFor', () => {
  it('gives the rows only to the native app on a phone-class window', () => {
    for (const os of ['ios', 'android']) {
      expect(
        phoneTerminalKeyRowsFor({ os, tabletLayout: false, width: 390, fontScale: 1 })
      ).toEqual(planPhoneTerminalKeyRows({ width: 390, fontScale: 1 }))
    }
  })

  it('keeps the page build on its one row at every width', () => {
    for (const width of [320, 390, 430, 768]) {
      expect(
        phoneTerminalKeyRowsFor({ os: 'web', tabletLayout: width >= 700, width, fontScale: 1 })
      ).toBeNull()
    }
  })

  it('keeps tablets on their one row', () => {
    expect(
      phoneTerminalKeyRowsFor({ os: 'ios', tabletLayout: true, width: 1024, fontScale: 1 })
    ).toBeNull()
  })
})
