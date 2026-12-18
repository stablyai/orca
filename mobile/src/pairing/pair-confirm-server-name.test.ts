import { describe, expect, it } from 'vitest'
import { keepPairConfirmServerName, pairConfirmServerName } from './pair-confirm-server-name'

describe('pair-confirm server name', () => {
  it('names the server only for a page navigation, and strips the name from the route', () => {
    const code = 'orca://pair?code=abc_-1'
    // A deep link opens the route directly: its server param is never read.
    expect(pairConfirmServerName('orca://pair?code=deep-link')).toBeNull()

    const href = keepPairConfirmServerName(
      `/pair-confirm?code=${encodeURIComponent(code)}&server=${encodeURIComponent('Build server')}`
    )
    expect(href).toBe(`/pair-confirm?code=${encodeURIComponent(code)}`)
    expect(pairConfirmServerName(code)).toBe('Build server')
    expect(keepPairConfirmServerName('/h/host?server=x')).toBe('/h/host?server=x')
  })

  it('caps a long server name without splitting an emoji at the limit', () => {
    const code = 'emoji-cap'
    const server = `${'s'.repeat(79)}\u{1F600}tail`
    keepPairConfirmServerName(`/pair-confirm?code=${code}&server=${encodeURIComponent(server)}`)
    expect(pairConfirmServerName(code)).toBe('s'.repeat(79))
  })
})
