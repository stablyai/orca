import { afterEach, describe, expect, it, vi } from 'vitest'

import { holdLaunch, isLaunchStarting, recordFreshLaunch, retireLaunch } from './launch-evidence'
import type { PtyLaunchFacts } from './launch-evidence'

const launch = {
  agent: 'antigravity',
  token: 'token-1',
  config: { agentArgs: '', agentEnv: {} }
} as const

function freshLaunchPty(): PtyLaunchFacts {
  const pty: PtyLaunchFacts = { incarnationId: 'inc-1' }
  recordFreshLaunch(pty, launch)
  return pty
}

describe('isLaunchStarting', () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  it('vouches for a fresh launch of the same agent only', () => {
    const pty = freshLaunchPty()
    expect(isLaunchStarting(pty, 'antigravity')).toBe(true)
    expect(isLaunchStarting(pty, 'codex')).toBe(false)
  })

  it('stops once the launch retires', () => {
    const pty = freshLaunchPty()
    retireLaunch(pty)
    expect(isLaunchStarting(pty, 'antigravity')).toBe(false)
  })

  it('stops 10 s after the launch', () => {
    vi.useFakeTimers()
    const pty = freshLaunchPty()
    vi.advanceTimersByTime(10_000)
    expect(isLaunchStarting(pty, 'antigravity')).toBe(false)
  })

  it('ignores a launch a reattach held, which has no start time', () => {
    const pty: PtyLaunchFacts = { incarnationId: 'inc-1' }
    holdLaunch(pty, 'inc-1', launch)
    expect(isLaunchStarting(pty, 'antigravity')).toBe(false)
  })
})
