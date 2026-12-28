import { afterEach, describe, expect, it, vi } from 'vitest'
import { languageBrowserMatches } from './language-browser-search'

describe('languageBrowserMatches', () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('finds Italian under a Turkish host locale', () => {
    const lower = String.prototype.toLocaleLowerCase
    vi.spyOn(String.prototype, 'toLocaleLowerCase').mockImplementation(function (
      this: string,
      locales?: string | string[]
    ) {
      return lower.call(this, locales ?? 'tr-TR')
    })

    expect('Italian'.toLocaleLowerCase()).toBe('ıtalian')
    expect(languageBrowserMatches('italian', 'Italiano', 'Italian')).toBe(true)
  })
})
