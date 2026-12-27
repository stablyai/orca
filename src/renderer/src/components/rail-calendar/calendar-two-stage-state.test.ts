import { describe, expect, it } from 'vitest'
import {
  collapseDetailStage,
  createInitialTwoStageState,
  expandDetailStage,
  parseDetailNotes,
  resolveActiveSelectedItemId,
  selectDateInTwoStage,
  selectItemInTwoStage
} from './calendar-two-stage-state'

describe('three-stage calendar detail handle state (collapsed <-> default <-> expanded)', () => {
  it('transitions cleanly across collapsed, default, and expanded via up and down handles', () => {
    let state = createInitialTwoStageState('2026-12-25', 'todo-1')
    expect(state.detailStage).toBe('default')

    // Click ^ from default -> expanded to top
    state = expandDetailStage(state)
    expect(state.detailStage).toBe('expanded')
    // Already at top: idempotent
    expect(expandDetailStage(state)).toBe(state)

    // Click v from expanded -> back to default
    state = collapseDetailStage(state)
    expect(state.detailStage).toBe('default')

    // Click v from default -> collapsed completely to bottom
    state = collapseDetailStage(state)
    expect(state.detailStage).toBe('collapsed')
    // Already at bottom: idempotent
    expect(collapseDetailStage(state)).toBe(state)

    // Click ^ from collapsed -> back to default -> click ^ again -> expanded
    state = expandDetailStage(state)
    expect(state.detailStage).toBe('default')
    state = expandDetailStage(state)
    expect(state.detailStage).toBe('expanded')
  })

  it('keeps collapsed full-calendar uninterrupted on date switch and keeps expanded on right-list item switch', () => {
    let state = createInitialTwoStageState('2026-12-25', 'todo-1')

    // Collapse to bottom, then click another date on the full-height month grid
    state = collapseDetailStage(state)
    state = selectDateInTwoStage(state, '2026-12-26', 'todo-26')
    expect(state).toEqual({
      selectedDate: '2026-12-26',
      selectedItemId: 'todo-26',
      detailStage: 'collapsed'
    })

    // Restore to default, then expand to top
    state = expandDetailStage(expandDetailStage(state))
    expect(state.detailStage).toBe('expanded')

    // Clicking another item in the right-hand list keeps expanded stage and swaps details live
    state = selectItemInTwoStage(state, 'bot-26')
    expect(state).toEqual({
      selectedDate: '2026-12-26',
      selectedItemId: 'bot-26',
      detailStage: 'expanded'
    })

    // Switching to another date from expanded returns cleanly to default
    state = selectDateInTwoStage(state, '2026-12-27', 'todo-27')
    expect(state).toEqual({
      selectedDate: '2026-12-27',
      selectedItemId: 'todo-27',
      detailStage: 'default'
    })
  })

  it('falls back to the first available item when the selected item is removed or filtered out', () => {
    expect(resolveActiveSelectedItemId('item-2', ['item-1', 'item-2'])).toBe('item-2')
    expect(resolveActiveSelectedItemId('removed', ['item-1', 'item-2'])).toBe('item-1')
    expect(resolveActiveSelectedItemId('removed', [])).toBeNull()
  })

  it('parses multi-line notes into summary and structured key points for stage-2 view', () => {
    const parsed = parseDetailNotes('Lead summary line\n- Point A\n- Point B\n1. Point C')
    expect(parsed.summary).toBe('Lead summary line')
    expect(parsed.points).toEqual(['Point A', 'Point B', 'Point C'])
  })
})
