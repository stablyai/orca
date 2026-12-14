import { describe, expect, it } from 'vitest'
import { isMacSecondaryClick } from './browser-toolbar-secondary-click'

const click = (overrides: Partial<Parameters<typeof isMacSecondaryClick>[0]> = {}) => ({
  ctrlKey: false,
  metaKey: false,
  ...overrides
})

describe('isMacSecondaryClick', () => {
  it('treats macOS Ctrl-click as secondary and every primary gesture as primary', () => {
    expect(isMacSecondaryClick(click({ ctrlKey: true }), true)).toBe(true)

    expect(isMacSecondaryClick(click(), true)).toBe(false)
    expect(isMacSecondaryClick(click({ metaKey: true }), true)).toBe(false)
    expect(isMacSecondaryClick(click({ ctrlKey: true }), false)).toBe(false)
  })
})
