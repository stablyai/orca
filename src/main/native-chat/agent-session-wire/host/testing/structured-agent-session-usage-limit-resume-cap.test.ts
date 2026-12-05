import { describe, expect, it, vi } from 'vitest'
import { AgentSessionJournalError } from '../../../agent-session-journal/writing/journal-write-guards'
import { StructuredAgentSessionUsageLimitContinue } from '../../recovery/structured-agent-session-usage-limit-continue'
import {
  USAGE_LIMIT_CONTINUE_MAX_RESUME_HOLD_MS as MAX_HOLD,
  USAGE_LIMIT_CONTINUE_MAX_RESUMING as CAP
} from '../../recovery/structured-agent-session-usage-limit-resume'
import type { UsageLimitSweepDeps } from '../../recovery/structured-agent-session-host-background'
import type { HostUsageLimitCut } from '../../recovery/structured-agent-session-usage-limit-chain'

const HOST = 'host-1'
const RESET = 60_000

function cutFor(id: string, resetsAt: number): HostUsageLimitCut {
  return { chain: 0, turnItemId: `turn-${id}`, resetsAt, turnEndedAt: 0 }
}

type Harness = {
  limit: StructuredAgentSessionUsageLimitContinue
  sends: string[]
  /** Sessions whose resumed turn is still running (not yet ended). */
  running: () => string[]
  warn: ReturnType<typeof vi.fn>
  endTurn: (id: string) => void
  advanceClock: (ms: number) => void
  closeChat: (id: string) => void
  setMemory: (level: 'none' | 'moderate' | 'critical') => void
}

function makeHarness(
  count: number,
  resetFor: (index: number) => number = () => RESET,
  options: {
    onSend?: () => void
    /** Runs after admission, just before the send's beforeRun commit check. */
    onBeforeRun?: () => void
    readError?: (id: string) => unknown
    memoryLevel?: () => 'none' | 'moderate' | 'critical'
  } = {}
): Harness {
  const ids = Array.from({ length: count }, (_, i) => `s${i}`)
  const clock = { now: RESET + 30_000 }
  const visible = [...ids]
  const running = new Set<string>()
  const sends: string[] = []
  const warn = vi.fn()
  let memory: 'none' | 'moderate' | 'critical' = 'none'
  let fence = 0
  const records = new Map(
    ids.map((id) => [
      id,
      {
        provider: 'claude',
        location: { executionHostId: HOST, wslDistro: 'wsl' },
        lease: { runtimeFence: 1 }
      }
    ])
  )
  const deps = {
    host: {
      logger: { warn, error: vi.fn() },
      store: {
        hostId: HOST,
        listVisibleSessionIds: () => visible,
        listBackgroundSessionIds: () => [],
        isSessionTabVisible: (id: string) => visible.includes(id),
        isSessionInBackground: () => false,
        getRecord: (id: string) => records.get(id) ?? null,
        cancelUsageLimitContinue: async () => undefined
      },
      usageLimitAutoContinue: {
        isEnabled: () => true,
        isWorkspaceAsleep: () => false,
        subscribe: () => () => {}
      }
    },
    sessions: new Map(ids.map((id) => [id, { child: null }])),
    // A successful continue consumes the cut: the chat is no longer due once it has been sent.
    readLoadedCut: async (id: string) =>
      sends.includes(id) ? null : cutFor(id, resetFor(Number(id.slice(1)))),
    readSavedCut: async () => null,
    serialize: async <T>(_id: string, run: () => Promise<T>): Promise<T> => run(),
    send: async (params: {
      envelope?: { sessionId?: string }
      beforeRun?: () => void | Promise<void>
    }) => {
      const id = params.envelope?.sessionId ?? ''
      // As the real mutation: the commit check runs after the session-lane wait, before acceptance.
      options.onBeforeRun?.()
      await params.beforeRun?.()
      sends.push(id)
      running.add(id)
      fence += 1
      options.onSend?.()
      return {
        ok: true,
        replayed: false,
        fence,
        cursor: undefined,
        value: { clientMessageId: 'c' }
      }
    },
    agentHasOpenWork: async (id: string, fence: number | undefined) => {
      const readError = options.readError?.(id)
      if (readError !== undefined) {
        throw readError
      }
      // As the real host reader: without a fence the resumed turn's end cannot be confirmed.
      return fence === undefined || running.has(id)
    },
    // The pre-revision release signal ("agent process is ready"), always true; the revised sweep
    // ignores it, so this documents the behavior the "agent stays busy" test catches on the old commit.
    agentTurnStarted: () => true,
    publish: () => {},
    now: () => clock.now,
    memoryLevel: options.memoryLevel ?? (() => memory)
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a test double with minimal deps shapes.
  const sweepDeps = deps as unknown as UsageLimitSweepDeps

  const limit = new StructuredAgentSessionUsageLimitContinue(sweepDeps)
  return {
    limit,
    sends,
    running: () => [...running],
    warn,
    endTurn: (id) => running.delete(id),
    advanceClock: (ms) => {
      clock.now += ms
    },
    closeChat: (id) => {
      const at = visible.indexOf(id)
      if (at !== -1) {
        visible.splice(at, 1)
      }
    },
    setMemory: (level) => {
      memory = level
    }
  }
}

describe('usage-limit continue resume cap', () => {
  it('never runs more than the cap at once; the rest start oldest-first as earlier turns end', async () => {
    const { limit, sends, running, endTurn } = makeHarness(5)

    await limit.tick()
    expect(sends).toEqual(['s0', 's1'])
    expect(running()).toEqual(['s0', 's1'])

    // Still busy: no more start while the cap of running turns is occupied.
    await limit.tick()
    expect(sends).toEqual(['s0', 's1'])
    expect(running().length).toBe(CAP)

    // As each resumed turn ends, the next oldest starts.
    endTurn('s0')
    await limit.tick()
    expect(sends).toEqual(['s0', 's1', 's2'])
    expect(running().length).toBe(CAP)

    endTurn('s1')
    await limit.tick()
    expect(sends).toEqual(['s0', 's1', 's2', 's3'])
    expect(running().length).toBe(CAP)

    endTurn('s2')
    endTurn('s3')
    await limit.tick()
    expect(sends).toEqual(['s0', 's1', 's2', 's3', 's4'])
  })

  it('resumes the oldest cut first when a reset fans out across staggered cuts', async () => {
    // s0 reset earliest, s2 latest; all are already past their reset, so all are due.
    const { limit, sends, endTurn } = makeHarness(3, (i) => RESET - (2 - i) * 10_000)

    await limit.tick()
    expect(sends).toEqual(['s0', 's1'])

    endTurn('s0')
    endTurn('s1')
    await limit.tick()
    expect(sends).toEqual(['s0', 's1', 's2'])
  })

  it('reports the deferral reason while the cap holds sessions back', async () => {
    const { limit, warn } = makeHarness(4)
    await limit.tick()
    await limit.tick()
    expect(warn).toHaveBeenCalledWith(
      'usage-limit deferred',
      expect.objectContaining({ scope: 'usage-limit-continue', reason: 'resume-cap' })
    )
  })

  it('starts no resume under memory pressure and resumes once it clears', async () => {
    const { limit, sends, warn, setMemory } = makeHarness(3)

    setMemory('critical')
    await limit.tick()
    expect(sends).toEqual([])
    expect(warn).toHaveBeenCalledWith(
      'usage-limit deferred',
      expect.objectContaining({ reason: 'memory-pressure' })
    )

    setMemory('none')
    await limit.tick()
    expect(sends).toEqual(['s0', 's1'])
  })

  it('resumes a handful of sessions promptly in one pass', async () => {
    const { limit, sends } = makeHarness(2)
    await limit.tick()
    expect(sends).toEqual(['s0', 's1'])
  })

  it('releases a slot when the resumed turn ends', async () => {
    const { limit, sends, endTurn } = makeHarness(3)
    await limit.tick()
    expect(sends).toEqual(['s0', 's1'])

    endTurn('s0')
    await limit.tick()
    expect(sends).toEqual(['s0', 's1', 's2'])
  })

  it('releases a slot when the max hold time passes', async () => {
    const { limit, sends, advanceClock } = makeHarness(3)
    await limit.tick()
    expect(sends).toEqual(['s0', 's1'])

    advanceClock(MAX_HOLD)
    await limit.tick()
    expect(sends).toEqual(['s0', 's1', 's2'])
  })

  it('releases a slot when the chat closes', async () => {
    const { limit, sends, closeChat } = makeHarness(3)
    await limit.tick()
    expect(sends).toEqual(['s0', 's1'])

    closeChat('s0')
    await limit.tick()
    expect(sends).toEqual(['s0', 's1', 's2'])
  })

  it('stops the pass when memory turns critical after the first resume', async () => {
    let critical = false
    const { limit, sends, warn } = makeHarness(3, undefined, {
      onSend: () => {
        critical = true
      },
      memoryLevel: () => (critical ? 'critical' : 'none')
    })

    await limit.tick()
    // s0 resumed while memory was fine; the next admission saw critical pressure and stopped.
    expect(sends).toEqual(['s0'])
    expect(warn).toHaveBeenCalledWith(
      'usage-limit deferred',
      expect.objectContaining({ reason: 'memory-pressure' })
    )
  })

  it('defers an admitted resume when memory turns critical before it commits, spending no attempt', async () => {
    let critical = false
    let spike = true
    const { limit, sends, advanceClock } = makeHarness(1, undefined, {
      onBeforeRun: () => {
        if (spike) {
          critical = true
        }
      },
      memoryLevel: () => (critical ? 'critical' : 'none')
    })

    // Each pass admits under no pressure; memory turns critical while the send waits for the lane.
    // More passes than the attempt cap: a defer that spent an attempt would exhaust the chat.
    for (let i = 0; i < 6; i++) {
      critical = false
      await limit.tick()
      expect(sends).toEqual([])
      advanceClock(60_000)
    }

    spike = false
    critical = false
    await limit.tick()
    expect(sends).toEqual(['s0'])
  })

  it('keeps a slot when the open-work read rejects and releases it after the hold expires', async () => {
    const { limit, sends, advanceClock } = makeHarness(3, undefined, {
      readError: () => new Error('reader worker exited')
    })

    await limit.tick()
    expect(sends).toEqual(['s0', 's1'])

    // A transient read failure keeps the slot, so s2 is not admitted while s0/s1 may still run.
    await limit.tick()
    expect(sends).toEqual(['s0', 's1'])

    advanceClock(MAX_HOLD)
    await limit.tick()
    expect(sends).toEqual(['s0', 's1', 's2'])
  })

  it('keeps the cap when an accepted send throws before it can be confirmed', async () => {
    const { limit, sends, running, warn, endTurn, advanceClock } = makeHarness(5, undefined, {
      onSend: () => {
        throw new Error('dispatch failed after acceptance')
      }
    })

    await limit.tick()
    expect(sends).toEqual(['s0', 's1'])
    expect(running()).toEqual(['s0', 's1'])

    // Both resumes were accepted and may still be running: later passes cannot admit past the cap.
    await limit.tick()
    await limit.tick()
    expect(sends).toEqual(['s0', 's1'])
    expect(running().length).toBe(CAP)
    expect(warn).toHaveBeenCalledWith(
      'usage-limit deferred',
      expect.objectContaining({ reason: 'resume-cap' })
    )

    // Without a fence the turn end cannot be confirmed; only the hold expiry frees the slots.
    endTurn('s0')
    endTurn('s1')
    advanceClock(MAX_HOLD)
    await limit.tick()
    expect(sends).toEqual(['s0', 's1', 's2', 's3'])
  })

  it('never resends a chat whose unconfirmed send left its cut in place', async () => {
    const { limit, sends, advanceClock } = makeHarness(1, undefined, {
      onBeforeRun: () => {
        throw new Error('session lane dropped')
      }
    })

    // The throw cannot prove the message was refused: the cut stays, but no pass may send it again.
    for (let i = 0; i < 3; i++) {
      await limit.tick()
      expect(sends).toEqual([])
      advanceClock(60_000)
    }
  })

  it('releases an unconfirmed slot when its journal closes', async () => {
    const { limit, sends, endTurn } = makeHarness(3, undefined, {
      onSend: () => {
        throw new Error('dispatch failed after acceptance')
      },
      readError: (id) =>
        id === 's0' ? new AgentSessionJournalError('journal_closed', 'closed') : undefined
    })

    await limit.tick()
    expect(sends).toEqual(['s0', 's1'])

    endTurn('s0')
    await limit.tick()
    expect(sends).toEqual(['s0', 's1', 's2'])
  })
})
