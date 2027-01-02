import { describe, expect, it } from 'vitest'
import { windowTabStartupParams } from './window-tab-start-request'

describe('windowTabStartupParams', () => {
  it('preserves customCliAgent on the main-started local window tab params', () => {
    const customCliAgent = {
      agent: 'codex-work',
      displayName: 'Codex Work',
      icon: { kind: 'url' as const, url: 'https://example.com/icon.svg' }
    }

    const params = windowTabStartupParams({
      command: 'codex.exe --no-daemon',
      customCliAgent
    })

    expect(params.customCliAgent).toEqual(customCliAgent)
  })

  it('omits customCliAgent when not present on startup', () => {
    const params = windowTabStartupParams({
      command: 'codex.exe --no-daemon'
    })

    expect('customCliAgent' in params).toBe(false)
  })
})
