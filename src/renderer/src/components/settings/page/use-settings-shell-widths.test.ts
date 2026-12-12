// @vitest-environment happy-dom

import { describe, expect, it } from 'vitest'
import { nextSettingsShellWidthCapture } from './use-settings-shell-widths'

const wide = { compact: false, parentNarrow: false }
const compactWide = { compact: true, parentNarrow: false }
const compactNarrow = { compact: true, parentNarrow: true }

function owner(token: number) {
  const focused = document.createElement('button')
  return { focused, token, kind: 'parent' as const }
}

describe('nextSettingsShellWidthCapture', () => {
  it('records the pre-hide owner on the first real change', () => {
    const recorded = owner(4)
    const capture = nextSettingsShellWidthCapture(null, wide, compactNarrow, () => recorded)
    expect(capture).toEqual({ ...recorded, from: wide })
  })

  it('keeps the capture when the second of two same-frame events finds equal widths', () => {
    // A 400 -> 720 jump fires both media queries; the first call already committed both flags.
    const first = nextSettingsShellWidthCapture(null, compactNarrow, wide, () => owner(7))
    const second = nextSettingsShellWidthCapture(first, wide, wide, () => owner(99))
    expect(second).toBe(first)
  })

  it('keeps the first owner but takes the newest token when a second crossing lands before commit', () => {
    // Narrow swap first (no new token), then the compact crossing bumps the token.
    const first = nextSettingsShellWidthCapture(null, compactNarrow, compactWide, () => owner(3))
    const second = nextSettingsShellWidthCapture(first, compactWide, wide, () => owner(4))
    expect(second?.focused).toBe(first?.focused)
    expect(second?.kind).toBe('parent')
    expect(second?.token).toBe(4)
    expect(second?.from).toEqual(compactNarrow)
  })

  it('drops the capture when the widths return to where it was recorded before any commit', () => {
    const first = nextSettingsShellWidthCapture(null, wide, compactNarrow, () => owner(2))
    expect(nextSettingsShellWidthCapture(first, compactNarrow, wide, () => owner(3))).toBeNull()
  })

  it('records nothing for a no-op resample', () => {
    expect(nextSettingsShellWidthCapture(null, wide, wide, () => owner(1))).toBeNull()
  })
})
