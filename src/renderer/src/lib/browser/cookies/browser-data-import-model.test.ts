import { describe, expect, it } from 'vitest'
import { effectiveImportCategories } from './browser-data-import-model'

describe('effectiveImportCategories', () => {
  it('keeps Chromium-only categories enabled for Ego Lite and disables them for Firefox', () => {
    const allSelected = { passwords: true, cookies: true, history: true, extensions: true }

    expect(effectiveImportCategories(allSelected, 'ego-lite')).toEqual({
      passwords: true,
      cookies: true,
      history: true,
      extensions: true
    })
    expect(effectiveImportCategories(allSelected, 'firefox')).toEqual({
      passwords: false,
      cookies: true,
      history: true,
      extensions: false
    })
  })
})
