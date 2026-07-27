import { describe, expect, it } from 'vitest'
import { applyDividerEqualizeHint, PANE_DIVIDER_EQUALIZE_HINT } from './pane-divider-equalize-hint'

function makeDivider(): {
  title: string
  attrs: Record<string, string>
  setAttribute: (name: string, value: string) => void
} {
  const attrs: Record<string, string> = {}
  return {
    title: '',
    attrs,
    setAttribute(name: string, value: string) {
      attrs[name] = value
    }
  }
}

describe('applyDividerEqualizeHint', () => {
  it('names a vertical sash without adding permanent chrome', () => {
    const divider = makeDivider()
    applyDividerEqualizeHint(divider, true)
    expect(divider.title).toBe(PANE_DIVIDER_EQUALIZE_HINT)
    expect(divider.attrs.role).toBe('separator')
    expect(divider.attrs['aria-orientation']).toBe('vertical')
    expect(divider.attrs['aria-label']).toBe(PANE_DIVIDER_EQUALIZE_HINT)
  })

  it('marks a horizontal sash', () => {
    const divider = makeDivider()
    applyDividerEqualizeHint(divider, false)
    expect(divider.attrs['aria-orientation']).toBe('horizontal')
  })

  it('still sets the title when setAttribute is absent', () => {
    const divider = { title: '' }
    applyDividerEqualizeHint(divider, true)
    expect(divider.title).toBe(PANE_DIVIDER_EQUALIZE_HINT)
  })
})
