import { describe, expect, it } from 'vitest'
import { translateCustomStatusHookBody } from './custom-status-hook'
import { createHookListenerState } from './listener-state'
import { normalizeHookPayload } from './normalization/normalize-hook-payload'
import { resolveCustomHookRoute, resolveHookSource } from './source-routing'

describe('resolveCustomHookRoute', () => {
  it('routes valid custom claude, pi, and status hook paths and rejects invalid presets or IDs', () => {
    expect(resolveCustomHookRoute('/hook/custom/claude/my-claude-work')).toEqual({
      source: 'claude',
      agentId: 'my-claude-work',
      harness: 'claude'
    })
    expect(resolveCustomHookRoute('/hook/custom/pi/gentle-shell')).toEqual({
      source: 'pi',
      agentId: 'gentle-shell'
    })
    expect(resolveCustomHookRoute('/hook/custom/status/loop-cli')).toEqual({
      source: 'claude',
      agentId: 'loop-cli',
      translateStatusPayload: true
    })
    expect(resolveCustomHookRoute('/hook/custom/codex/my-agent')).toBeNull()
    expect(resolveCustomHookRoute('/hook/custom/claude/../etc')).toBeNull()
    expect(resolveCustomHookRoute('/hook/custom/claude/123-bad')).toBeNull()
    expect(resolveCustomHookRoute('/hook/claude')).toBeNull()
    expect(resolveHookSource('/hook/claude')).toBe('claude')
  })

  it('translates generic HTTP status webhook payloads through normalizeHookPayload', () => {
    const state = createHookListenerState()
    const paneKey = 'tab-1:11111111-1111-4111-8111-111111111111'

    const working = normalizeHookPayload(
      state,
      'claude',
      translateCustomStatusHookBody({
        paneKey,
        env: 'dev',
        status: 'working',
        prompt: 'Refactor auth',
        toolName: 'Bash',
        toolInput: { command: 'pnpm test' }
      }),
      'dev'
    )
    expect(working?.payload.state).toBe('working')
    expect(working?.payload.toolName).toBe('Bash')

    const waiting = normalizeHookPayload(
      state,
      'claude',
      translateCustomStatusHookBody({
        paneKey,
        env: 'dev',
        payload: { status: 'waiting', message: 'Approve command?' }
      }),
      'dev'
    )
    expect(waiting?.payload.state).toBe('waiting')

    const stopped = normalizeHookPayload(
      state,
      'claude',
      translateCustomStatusHookBody({
        paneKey,
        env: 'dev',
        status: 'stopped'
      }),
      'dev'
    )
    expect(stopped?.payload.state).toBe('done')
    expect(stopped?.payload.interrupted).toBe(true)

    // Start a fresh turn before reporting an error so the prior cancel verdict is cleared.
    normalizeHookPayload(
      state,
      'claude',
      translateCustomStatusHookBody({ paneKey, env: 'dev', status: 'working', prompt: 'Retry' }),
      'dev'
    )
    const failed = normalizeHookPayload(
      state,
      'claude',
      translateCustomStatusHookBody({
        paneKey,
        env: 'dev',
        status: 'error',
        message: 'Rate limit exceeded'
      }),
      'dev'
    )
    expect(failed?.payload.state).toBe('done')
    expect(failed?.payload.mainAgent?.outcome).toBe('failure')
  })
})
