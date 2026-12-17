import { expect, it, vi } from 'vitest'
import {
  latestAgentCliRelease,
  latestAgentCliReleaseWithFreshness
} from './agent-cli-latest-release'

const { refreshPin, pin, pinWithFreshness } = vi.hoisted(() => ({
  refreshPin: vi.fn<() => Promise<void>>(),
  pin: vi.fn<() => { version: string } | null>(() => null),
  pinWithFreshness: vi.fn<() => { value: { version: string } | null; fresh: boolean }>(() => ({
    value: null,
    fresh: false
  }))
}))

vi.mock('../claude/managed-runtime/claude-managed-runtime', () => ({
  CLAUDE_MANAGED_RUNTIME: { refreshPin, pin, pinWithFreshness }
}))

it('retains one release lookup across timed-out checks and publishes its eventual result', async () => {
  const answer = Promise.withResolvers<void>()
  refreshPin.mockImplementation(async () => {
    await answer.promise
    pin.mockReturnValue({ version: '2.3.4' })
    pinWithFreshness.mockReturnValue({ value: { version: '2.3.4' }, fresh: true })
  })
  const timeout = vi.spyOn(AbortSignal, 'timeout')
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})

  try {
    for (let attempt = 1; attempt <= 1_000; attempt += 1) {
      const caller = new AbortController()
      timeout.mockReturnValue(caller.signal)
      const check = latestAgentCliRelease({ kind: 'claude' })
      caller.abort()
      expect(await check).toBeNull()
      if (attempt === 100 || attempt === 1_000) {
        expect(refreshPin).toHaveBeenCalledTimes(1)
      }
    }

    timeout.mockReturnValue(new AbortController().signal)
    const waiting = latestAgentCliRelease({ kind: 'claude' })
    answer.resolve()
    expect(await waiting).toBe('2.3.4')
    expect(refreshPin).toHaveBeenCalledTimes(1)
    expect(await latestAgentCliReleaseWithFreshness({ kind: 'claude' })).toEqual({
      value: '2.3.4',
      fresh: true
    })
  } finally {
    answer.resolve()
    timeout.mockRestore()
    warn.mockRestore()
  }
})
