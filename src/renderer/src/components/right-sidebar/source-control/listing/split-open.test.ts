import { describe, expect, it } from 'vitest'
import {
  isSourceControlSecondaryClick,
  isSourceControlSplitOpenModifier,
  type SourceControlRowOpenEvent
} from './split-open'

const click = (overrides: Partial<SourceControlRowOpenEvent> = {}): SourceControlRowOpenEvent => ({
  altKey: false,
  ctrlKey: false,
  metaKey: false,
  shiftKey: false,
  ...overrides
})

describe('isSourceControlSecondaryClick', () => {
  it('treats macOS Ctrl-click as the secondary click the context menu handles', () => {
    expect(isSourceControlSecondaryClick(click({ ctrlKey: true }), true)).toBe(true)
    // Cmd-click is multi-select, and Ctrl is a primary modifier off macOS.
    expect(isSourceControlSecondaryClick(click({ metaKey: true }), true)).toBe(false)
    expect(isSourceControlSecondaryClick(click({ ctrlKey: true }), false)).toBe(false)
  })
})

describe('isSourceControlSplitOpenModifier', () => {
  it('never treats macOS Ctrl-click as an open-in-split gesture', () => {
    expect(isSourceControlSplitOpenModifier(click({ ctrlKey: true }), true)).toBe(false)
    expect(isSourceControlSplitOpenModifier(click({ metaKey: true }), true)).toBe(true)
    expect(isSourceControlSplitOpenModifier(click({ ctrlKey: true }), false)).toBe(true)
  })
})
