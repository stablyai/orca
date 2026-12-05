import { describe, expect, it } from 'vitest'
import {
  createContextMenuItem,
  removeContextMenuItem,
  updateContextMenuItem
} from './browser-extension-context-menu-model'

describe('context menu radio runs', () => {
  it('keeps the last checked radio when removing a separator joins two runs, as Chromium does', () => {
    let items = createContextMenuItem([], { id: 'small', type: 'radio', title: 'Small' })
    items = createContextMenuItem(items, { id: 'large', type: 'radio', title: 'Large' })
    items = createContextMenuItem(items, { id: 'divider', type: 'separator' })
    items = createContextMenuItem(items, { id: 'light', type: 'radio', title: 'Light' })
    items = createContextMenuItem(items, {
      id: 'dark',
      type: 'radio',
      title: 'Dark',
      checked: true
    })

    const joined = removeContextMenuItem(items, 'divider')

    expect(joined.filter((item) => item.checked).map((item) => item.id)).toEqual(['dark'])
  })

  it('keeps a checked radio checked when an update unchecks it, as Chromium does', () => {
    let items = createContextMenuItem([], { id: 'small', type: 'radio', title: 'Small' })
    items = createContextMenuItem(items, {
      id: 'medium',
      type: 'radio',
      title: 'Medium',
      checked: true
    })
    items = createContextMenuItem(items, { id: 'large', type: 'radio', title: 'Large' })

    const updated = updateContextMenuItem(items, 'medium', { checked: false })

    expect(updated.filter((item) => item.checked).map((item) => item.id)).toEqual(['medium'])
  })
})

describe('context menu parents', () => {
  it('moves a reparented item after its new siblings, as Chromium does', () => {
    let items = createContextMenuItem([], { id: 'first', title: 'First' })
    items = createContextMenuItem(items, { id: 'second', title: 'Second' })
    items = createContextMenuItem(items, { id: 'child', title: 'Child', parentId: 'first' })
    items = createContextMenuItem(items, { id: 'older', title: 'Older', parentId: 'second' })

    const moved = updateContextMenuItem(items, 'child', { parentId: 'second' })

    expect(moved.filter((item) => item.parentId === 'second').map((item) => item.id)).toEqual([
      'older',
      'child'
    ])
  })
})
