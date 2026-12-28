import { afterEach, describe, expect, it, vi } from 'vitest'
import { matchesAppQuery } from './bot-app-catalog'

describe('matchesAppQuery', () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('finds app text with ASCII capital I under a Turkish host locale', () => {
    const lower = String.prototype.toLocaleLowerCase
    vi.spyOn(String.prototype, 'toLocaleLowerCase').mockImplementation(function (
      this: string,
      locales?: string | string[]
    ) {
      return lower.call(this, locales ?? 'tr-TR')
    })

    expect('Issues, events and releases'.toLocaleLowerCase()).toBe('ıssues, events and releases')
    expect(matchesAppQuery('issue', 'Sentry', 'Issues, events and releases')).toBe(true)
  })
})
