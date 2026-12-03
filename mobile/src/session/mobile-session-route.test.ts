import { describe, expect, it } from 'vitest'
import { pagePathnameOnHost } from './mobile-session-route'

describe('pagePathnameOnHost', () => {
  it("keeps only places on the page's own host", () => {
    expect(pagePathnameOnHost('/h/mac/session/bot%3Aronin?standalone=1', 'mac')).toBe(
      '/h/mac/session/bot%3Aronin'
    )
    expect(pagePathnameOnHost('/h/mac', 'mac')).toBe('/h/mac')
    expect(pagePathnameOnHost('/h/studio/session/bot%3Aronin', 'mac')).toBe('')
    expect(pagePathnameOnHost('/h/mac2/session/bot%3Aronin', 'mac')).toBe('')
  })
})
