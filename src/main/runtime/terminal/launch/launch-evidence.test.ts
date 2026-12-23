import { afterEach, describe, expect, it, vi } from 'vitest'

import {
  heldLaunchConfig,
  holdLaunch,
  isLaunchStarting,
  launchStatement,
  recordFreshLaunch,
  retireLaunch,
  retireReplacedLaunch
} from './launch-evidence'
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

  it('holds an unrecorded fresh launch without forging held config', () => {
    vi.useFakeTimers()
    const pty: PtyLaunchFacts = { incarnationId: 'inc-1' }
    recordFreshLaunch(pty, { agent: 'antigravity' })

    expect(pty.launchEvidence?.kind).toBe('held')
    expect(isLaunchStarting(pty, 'antigravity')).toBe(true)
    expect(isLaunchStarting(pty, 'codex')).toBe(false)
    expect(heldLaunchConfig(pty, 'antigravity')).toBeUndefined()
    expect(launchStatement(pty, 'antigravity')).toBeNull()

    vi.advanceTimersByTime(10_000)
    expect(isLaunchStarting(pty, 'antigravity')).toBe(false)

    recordFreshLaunch(pty, { agent: 'antigravity' })
    retireLaunch(pty)
    expect(pty.launchEvidence?.kind).toBe('gone')
    expect(isLaunchStarting(pty, 'antigravity')).toBe(false)
  })

  it('records gone without a start marker when no agent is recorded', () => {
    const pty: PtyLaunchFacts = { incarnationId: 'inc-1' }
    recordFreshLaunch(pty, {})
    expect(pty.launchEvidence?.kind).toBe('gone')
    expect(isLaunchStarting(pty, 'antigravity')).toBe(false)
  })

  it('holds token without config and scopes marker to incarnationId', () => {
    const pty: PtyLaunchFacts = { incarnationId: 'inc-1' }
    recordFreshLaunch(pty, { agent: 'antigravity', token: 'token-1' })
    expect(pty.launchEvidence?.kind).toBe('held')
    expect(isLaunchStarting(pty, 'antigravity')).toBe(true)
    expect(heldLaunchConfig(pty, 'antigravity')).toBeUndefined()
    expect(launchStatement(pty, 'antigravity')).toBeNull()

    const unbound: PtyLaunchFacts = { incarnationId: null }
    recordFreshLaunch(unbound, { agent: 'antigravity' })
    retireReplacedLaunch(unbound, 'inc-1')
    unbound.incarnationId = 'inc-1'
    expect(isLaunchStarting(unbound, 'antigravity')).toBe(true)
    unbound.incarnationId = 'inc-2'
    expect(isLaunchStarting(unbound, 'antigravity')).toBe(false)
  })
})
