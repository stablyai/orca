import { describe, expect, it } from 'vitest'
import { isMacControlClick } from './ProjectWindowMarkerRow'

describe('isMacControlClick', () => {
  it('blocks macOS Ctrl-click without blocking Cmd+Ctrl-click', () => {
    expect(isMacControlClick({ ctrlKey: true, metaKey: false }, true)).toBe(true)
    expect(isMacControlClick({ ctrlKey: true, metaKey: true }, true)).toBe(false)
  })

  it('keeps Ctrl-click behavior unchanged off macOS', () => {
    expect(isMacControlClick({ ctrlKey: true, metaKey: false }, false)).toBe(false)
    expect(isMacControlClick({ ctrlKey: false, metaKey: false }, true)).toBe(false)
  })
})
