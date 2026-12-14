import { describe, expect, it } from 'vitest'
import { isMacSecondaryClick } from './prevent-secondary-menu-selection'

type Click = Parameters<typeof isMacSecondaryClick>[0]

const click = (overrides: Partial<Click> = {}): Click => ({
  button: 0,
  ctrlKey: false,
  metaKey: false,
  ...overrides
})

describe('isMacSecondaryClick', () => {
  it('treats macOS Ctrl-click as secondary and every primary gesture as primary', () => {
    expect(isMacSecondaryClick(click({ ctrlKey: true }), true)).toBe(true)
    expect(isMacSecondaryClick(click({ button: 2 }), false)).toBe(true)

    expect(isMacSecondaryClick(click(), true)).toBe(false)
    expect(isMacSecondaryClick(click({ metaKey: true }), true)).toBe(false)
    expect(isMacSecondaryClick(click({ ctrlKey: true }), false)).toBe(false)
  })
})
