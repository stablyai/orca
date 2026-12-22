import { describe, expect, it } from 'vitest'
import { resolveLiveAgentCount } from './quibo-live-agent-count'

describe('resolveLiveAgentCount', () => {
  it('prefers open sessions when the engine reports none', () => {
    expect(resolveLiveAgentCount(0, 4)).toBe(4)
  })

  it('prefers engine agents when they outnumber open sessions', () => {
    expect(resolveLiveAgentCount(3, 1)).toBe(3)
  })

  it('treats missing sides as zero', () => {
    expect(resolveLiveAgentCount(-2, 2)).toBe(2)
    expect(resolveLiveAgentCount(2, -1)).toBe(2)
  })
})
