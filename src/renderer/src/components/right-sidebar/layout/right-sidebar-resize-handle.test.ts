import { describe, expect, it, vi } from 'vitest'

vi.mock('@/i18n/use-translate', () => ({
  useTranslate: () => (_key: string, fallback: string) => fallback
}))
vi.mock('../../pane-resize/PaneSplitResizeHandle', () => ({
  PanelDragHandleBand: () => null
}))

import { rightSidebarKeyboardSize } from './right-sidebar-resize-handle'

const key = (k: string, shiftKey = false): Pick<KeyboardEvent, 'key' | 'shiftKey'> => ({
  key: k,
  shiftKey
})

describe('rightSidebarKeyboardSize above the workspace', () => {
  it('grows the height with Down and shrinks it with Up', () => {
    expect(rightSidebarKeyboardSize(key('ArrowDown'), 300, 160, 600, true)).toBe(316)
    expect(rightSidebarKeyboardSize(key('ArrowUp'), 300, 160, 600, true)).toBe(284)
    expect(rightSidebarKeyboardSize(key('ArrowDown', true), 300, 160, 600, true)).toBe(364)
    expect(rightSidebarKeyboardSize(key('ArrowUp', true), 300, 160, 600, true)).toBe(236)
  })

  it('leaves Left and Right to the side placement', () => {
    expect(rightSidebarKeyboardSize(key('ArrowLeft'), 300, 160, 600, true)).toBeNull()
    expect(rightSidebarKeyboardSize(key('ArrowRight'), 300, 160, 600, true)).toBeNull()
    expect(rightSidebarKeyboardSize(key('ArrowDown'), 300, 200, 800, false)).toBeNull()
    expect(rightSidebarKeyboardSize(key('ArrowUp'), 300, 200, 800, false)).toBeNull()
  })

  it('keeps the height between the smallest and largest', () => {
    expect(rightSidebarKeyboardSize(key('ArrowDown', true), 580, 160, 600, true)).toBe(600)
    expect(rightSidebarKeyboardSize(key('ArrowUp', true), 180, 160, 600, true)).toBe(160)
    expect(rightSidebarKeyboardSize(key('Home'), 300, 160, 600, true)).toBe(160)
    expect(rightSidebarKeyboardSize(key('End'), 300, 160, 600, true)).toBe(600)
  })
})
