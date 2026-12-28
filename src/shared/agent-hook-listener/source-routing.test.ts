import { describe, expect, it } from 'vitest'
import { resolveCustomHookRoute, resolveHookSource } from './source-routing'

describe('resolveCustomHookRoute', () => {
  it('routes valid custom claude and pi hook paths and rejects invalid presets or IDs', () => {
    expect(resolveCustomHookRoute('/hook/custom/claude/my-claude-work')).toEqual({
      source: 'claude',
      agentId: 'my-claude-work'
    })
    expect(resolveCustomHookRoute('/hook/custom/pi/gentle-shell')).toEqual({
      source: 'pi',
      agentId: 'gentle-shell'
    })
    expect(resolveCustomHookRoute('/hook/custom/codex/my-agent')).toBeNull()
    expect(resolveCustomHookRoute('/hook/custom/claude/../etc')).toBeNull()
    expect(resolveCustomHookRoute('/hook/custom/claude/123-bad')).toBeNull()
    expect(resolveCustomHookRoute('/hook/claude')).toBeNull()
    expect(resolveHookSource('/hook/claude')).toBe('claude')
  })
})
