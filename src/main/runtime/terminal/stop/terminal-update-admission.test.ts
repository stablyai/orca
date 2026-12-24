import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  TerminalUpdateAdmission,
  TerminalUpdateAdmissionClosedError
} from './terminal-update-admission'

afterEach(() => {
  vi.useRealTimers()
})

describe('TerminalUpdateAdmission unified paths', () => {
  it('never authorizes a stop under a different or expired fence', async () => {
    let now = 1_000
    const admission = new TerminalUpdateAdmission(undefined, () => now)
    const deadline = admission.close(60_000, 'owner')
    const conflicted = await admission.closeAndCount({ durationMs: 60_000 }, async () => {
      throw new Error('must not recount under another stop’s fence')
    })
    expect(conflicted.settled).toBe(false)
    expect(admission.ownsFence('owner', deadline)).toBe(true)
    expect(admission.pausesAttachedChatSends()).toBe(true)
    now = deadline
    expect(admission.pausesAttachedChatSends()).toBe(false)
    const expired = await admission.closeAndCount(
      { durationMs: 60_000, pauseChatSends: true },
      async () => {
        expect(admission.pausesAttachedChatSends()).toBe(true)
        now += 60_000
        return 0
      }
    )
    expect(expired.settled).toBe(false)
    expect(admission.pausesAttachedChatSends()).toBe(false)
  })

  it.each(['timed', 'lease', 'exit'] as const)(
    'queries only the one named session while closed via %s',
    async (closeKind) => {
      const queries: (readonly string[])[] = []
      let reply: 'live' | 'null' | 'throw' = 'live'
      const admission = new TerminalUpdateAdmission(async (sessionIds) => {
        queries.push(sessionIds)
        if (reply === 'null') {
          return null
        }
        if (reply === 'throw') {
          throw new Error('daemon silent')
        }
        return sessionIds.filter((id) => id === 'live-session')
      })
      if (closeKind === 'timed') {
        admission.close(60_000, 'census-1')
      } else if (closeKind === 'lease') {
        admission.acquireCloseLease()
      } else {
        admission.holdUntilExit()
      }

      expect(admission.pausesAttachedChatSends()).toBe(true)
      const admitted = await admission.admit('live-session')
      expect(admitted.attachOnly).toBe(true)
      admitted.release()
      await expect(admission.admit('dead-session')).rejects.toBeInstanceOf(
        TerminalUpdateAdmissionClosedError
      )
      reply = 'null'
      await expect(admission.admit('live-session')).rejects.toBeInstanceOf(
        TerminalUpdateAdmissionClosedError
      )
      reply = 'throw'
      await expect(admission.admit('live-session')).rejects.toBeInstanceOf(
        TerminalUpdateAdmissionClosedError
      )
      await expect(admission.admit(undefined)).rejects.toBeInstanceOf(
        TerminalUpdateAdmissionClosedError
      )

      expect(queries).toEqual([
        ['live-session'],
        ['dead-session'],
        ['live-session'],
        ['live-session']
      ])
    }
  )

  it('shares close, spawn-settle wait and count across timed and lease close modes', async () => {
    vi.useFakeTimers()
    let now = 1_000
    const admission = new TerminalUpdateAdmission(
      async () => [],
      () => now
    )
    const count = vi.fn(async () => 'counted')

    // Timed mode: unsettled pre-close spawn times out at 10s without counting.
    const inFlight = await admission.admit(undefined)
    const timedOut = admission.closeAndCount({ durationMs: 60_000, fenceId: 'f1' }, count)
    await vi.advanceTimersByTimeAsync(10_000)
    await expect(timedOut).resolves.toEqual({ settled: false, closedUntil: 61_000 })
    expect(count).toHaveBeenCalledTimes(0)

    // Timed reopen (closedUntil = 0) skips the wait and runs count.
    await expect(
      admission.closeAndCount({ durationMs: 0, fenceId: 'f1' }, count)
    ).resolves.toMatchObject({ settled: true, value: 'counted', closedUntil: 0 })
    expect(count).toHaveBeenCalledTimes(1)

    // Lease mode: waits for in-flight spawn, survives a concurrent timed close/reopen, stays closed until released.
    const leased = admission.closeAndCount({ lease: true }, count)
    admission.close(60_000, 'other')
    admission.close(0, 'other')
    expect(admission.isClosed()).toBe(true)
    inFlight.release()
    const result = await leased
    expect(result).toMatchObject({ settled: true, value: 'counted', closedUntil: 0 })
    expect(admission.isClosed()).toBe(true)
    if (!result.settled) {
      throw new Error('expected lease to settle')
    }
    result.release()
    expect(admission.isClosed()).toBe(false)

    // Lease mode releases on unsettle, abort and count error.
    const stuck = await admission.admit(undefined)
    const stop = new AbortController()
    const aborted = admission.closeAndCount({ lease: true, signal: stop.signal }, count)
    stop.abort(new Error('stopping'))
    await expect(aborted).rejects.toThrow('stopping')
    expect(admission.isClosed()).toBe(false)

    const leaseTimeout = admission.closeAndCount({ lease: true }, count)
    await vi.advanceTimersByTimeAsync(10_000)
    await expect(leaseTimeout).resolves.toEqual({ settled: false, closedUntil: 0 })
    expect(admission.isClosed()).toBe(false)
    stuck.release()

    await expect(
      admission.closeAndCount({ lease: true }, async () => {
        throw new Error('count failed')
      })
    ).rejects.toThrow('count failed')
    expect(admission.isClosed()).toBe(false)
  })
})
