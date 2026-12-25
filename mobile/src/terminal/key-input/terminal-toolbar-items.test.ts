import { expect, it } from 'vitest'
import { normalizeTerminalAccessoryLayoutPreference } from './terminal-accessory-layout'

it('drops the retired History item from a saved toolbar and keeps the rest in order', () => {
  const saved = {
    version: 2,
    orderedBuiltInIds: [],
    visibleBuiltInIds: [],
    toolbarItemIds: ['paste', 'history', 'ctrl', 'custom:key-1']
  }
  expect(normalizeTerminalAccessoryLayoutPreference(saved).toolbarItemIds).toEqual([
    'paste',
    'ctrl',
    'custom:key-1'
  ])
})
