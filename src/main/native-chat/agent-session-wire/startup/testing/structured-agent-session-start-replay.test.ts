import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  refuse,
  type AgentSessionWireRefusal
} from '../../../../../shared/agent-session/failures/agent-session-wire-refusals'
import { agentSessionFailureFact } from '../../../../../shared/agent-session/failures/agent-session-failure'
import { AgentSessionAcquisitionExitProvenError } from '../../acquisition/structured-agent-session-acquisition-errors'
import {
  isLaunchAccountFenced,
  launchAccountFencedError
} from '../../providers/structured-agent-session-adapter-errors'
import { structuredAgentSessionStartRefused } from '../structured-agent-session-agent-start'
import { AgentSessionStartFailure } from '../structured-agent-session-start-failure'
import { withinBudget } from '../structured-agent-session-start-replay'

describe('a replay’s account read within the start’s budget', () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  /** A read that never answers, timed against a start with `ceilingMs` on a fake awake clock. */
  function heldRead(ceilingMs: number) {
    vi.useFakeTimers()
    let awake = 0
    const stop = new AbortController()
    const removed = vi.spyOn(stop.signal, 'removeEventListener')
    const settled = vi.fn()
    const failed = vi.fn()
    void withinBudget(
      new Promise<never>(() => {}),
      () => Math.max(0, ceilingMs - awake),
      stop.signal
    ).then(settled, failed)
    return {
      settled,
      failed,
      removed,
      stop: () => stop.abort(new Error('stopped')),
      sleep: (ms: number) => vi.advanceTimersByTimeAsync(ms),
      wake: (ms: number) => (awake += ms)
    }
  }

  it('waits out what the awake clock says is left when its timer fires early', async () => {
    const read = heldRead(300)
    // The timer fires, but the process was suspended: no awake time passed, so none is spent.
    await read.sleep(300)
    expect(read.settled).not.toHaveBeenCalled()
    expect(vi.getTimerCount()).toBe(1)
    // Part of the budget passes awake; the timer that fires next waits out only the rest.
    read.wake(180)
    await read.sleep(300)
    expect(read.settled).not.toHaveBeenCalled()
    read.wake(120)
    await read.sleep(120)
    expect(read.settled).toHaveBeenCalledWith('outOfBudget')
    expect(vi.getTimerCount()).toBe(0)
    expect(read.removed).toHaveBeenCalledWith('abort', expect.any(Function))
  })

  it('ends at once when the awake budget is already spent', async () => {
    const read = heldRead(0)
    await read.sleep(0)
    expect(read.settled).toHaveBeenCalledWith('outOfBudget')
    expect(vi.getTimerCount()).toBe(0)
  })

  it('settles with the read’s answer and leaves no timer or Stop listener', async () => {
    vi.useFakeTimers()
    const stop = new AbortController()
    const removed = vi.spyOn(stop.signal, 'removeEventListener')
    expect(await withinBudget(Promise.resolve('home'), () => 300, stop.signal)).toEqual({
      value: 'home'
    })
    expect(vi.getTimerCount()).toBe(0)
    expect(removed).toHaveBeenCalledWith('abort', expect.any(Function))
  })

  it('drops an answer that comes once the awake budget is spent, before its timer runs', async () => {
    vi.useFakeTimers()
    let left = 300
    const answer = Promise.withResolvers<string>()
    const settled = vi.fn()
    void withinBudget(answer.promise, () => left, new AbortController().signal).then(settled)
    // The awake budget runs out while the event loop has not yet run the timer.
    left = 0
    answer.resolve('home')
    await vi.advanceTimersByTimeAsync(0)
    expect(settled).toHaveBeenCalledWith('outOfBudget')
    expect(vi.getTimerCount()).toBe(0)
  })

  it('rejects with Stop’s reason and leaves no timer', async () => {
    const read = heldRead(300)
    read.stop()
    await read.sleep(0)
    expect(read.failed).toHaveBeenCalledWith(new Error('stopped'))
    expect(read.settled).not.toHaveBeenCalled()
    expect(vi.getTimerCount()).toBe(0)
  })
})

describe('a failed attach as a start’s outcome', () => {
  const failedStart = refuse(
    'agent_session_operation_invalid',
    { reason: 'providerStartFailed' },
    'Claude could not start.'
  )
  const noLogin = (retry: 'safe' | 'never') =>
    new AgentSessionAcquisitionExitProvenError(
      new AgentSessionStartFailure(
        new Error('not signed in'),
        retry,
        agentSessionFailureFact('notSignedIn', { account: 'managed' }),
        'claude-no-login'
      )
    )
  const outcome = (refusal: AgentSessionWireRefusal, error: unknown, aborted = false) =>
    structuredAgentSessionStartRefused(refusal, error, { aborted, expired: false })

  it('carries a no-login answer’s words and its replay key when it may run again', () => {
    expect(outcome(failedStart, noLogin('safe'))).toMatchObject({
      failure: { kind: 'notSignedIn' },
      replayOnce: 'claude-no-login',
      retry: true
    })
  })

  it('takes neither from a refusal that does not report that answer', () => {
    const other = refuse(
      'agent_session_ownership_unknown',
      { reason: 'ownerUnproven' },
      'The previous agent process could not be verified as stopped.'
    )
    const refused = outcome(other, noLogin('safe'))
    expect(refused).not.toHaveProperty('failure')
    expect(refused).not.toHaveProperty('replayOnce')
  })

  it('ends an answer that cannot run again as itself, never as a replay', () => {
    const refused = outcome(failedStart, noLogin('never'))
    expect(refused).toMatchObject({ failure: { kind: 'notSignedIn' }, retry: false })
    expect(refused).not.toHaveProperty('replayOnce')
  })

  it('keeps no key for a start that was stopped', () => {
    expect(outcome(failedStart, noLogin('safe'), true)).not.toHaveProperty('replayOnce')
  })

  it('marks a launch fenced off another account', () => {
    const fenced = launchAccountFencedError()
    expect(isLaunchAccountFenced(fenced)).toBe(true)
    expect(isLaunchAccountFenced(new Error('other'))).toBe(false)
    expect(outcome(failedStart, fenced)).toMatchObject({ accountFenced: true, retry: false })
  })
})
