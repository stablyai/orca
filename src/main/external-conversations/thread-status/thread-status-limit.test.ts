// A status line names a usage limit only while it is true: idle workers, nothing under them, and a
// reset still ahead on the account that hit it. A saved line is sent again only while it still is.
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ThreadStatusFact } from '../../../shared/connectors/external-conversation-link'
import {
  decideThreadStatus,
  threadStatusLimit,
  utcDay,
  type ThreadStatusCut,
  type ThreadStatusView
} from './thread-status-decide'
import { threadStatusLimitNow } from './thread-status-deps'
import { savedLineNow } from './thread-status-owed'
import { view as workerView } from './thread-status-test-harness'

const MIN = 60_000
const HOUR = 60 * MIN
const START = Date.UTC(2026, 11, 4, 20)
// Dec 5, 2:00 AM in Los Angeles.
const RESET = Date.UTC(2026, 11, 5, 10)
const TZ = 'America/Los_Angeles'

const idle: ThreadStatusView = { activity: 'idle', open: true, helpersRunning: false }
const claude: ThreadStatusCut = { agent: 'claude', resetsAt: RESET }
const codex: ThreadStatusCut = { agent: 'codex', resetsAt: RESET }

function armed(extra: Partial<NonNullable<ThreadStatusFact['armed']>> = {}): ThreadStatusFact {
  return {
    seq: 1,
    day: utcDay(START),
    dayCount: 1,
    armed: { at: START, turnEndAt: START, lastLineAt: START, lastBotAt: 0, dueStep: 0, ...extra }
  }
}

const limitAt = (now: number, view = idle, bot: ThreadStatusCut | null = claude) => {
  const cut = threadStatusLimit(view, bot, [], now)
  return cut && { agent: cut.agent, resetsAt: cut.resetsAt, timeZone: TZ }
}

afterEach(() => vi.restoreAllMocks())

describe('threadStatusLimit', () => {
  it("names the thread's own chat first, else the soonest of workers that all reported one", () => {
    const now = START
    const sooner = { agent: 'codex', resetsAt: RESET - HOUR }
    const pick = (bot: ThreadStatusCut | null, workers: (ThreadStatusCut | null)[]) =>
      threadStatusLimit(idle, bot, workers, now)?.agent ?? null
    expect(pick(claude, [sooner])).toBe('claude')
    expect(pick(null, [claude, sooner])).toBe('codex')
    // A tie names the same agent whatever order the workers read in.
    expect(pick(null, [codex, claude])).toBe('claude')
    expect(pick(null, [claude, codex])).toBe('claude')
    // A worker with no chat here, or one that reported none, may be running: nothing is said.
    expect(pick(null, [claude, null])).toBeNull()
    expect(pick(null, [])).toBeNull()
  })

  it('says nothing unless the workers are idle with nothing under them', () => {
    const view = (extra: Partial<ThreadStatusView>) => ({ ...idle, ...extra })
    expect(threadStatusLimit(view({ activity: 'working' }), claude, [], START)).toBeNull()
    expect(threadStatusLimit(view({ activity: 'unverifiable' }), claude, [], START)).toBeNull()
    expect(threadStatusLimit(view({ helpersRunning: true }), claude, [], START)).toBeNull()
  })

  it("never names a reset that is no longer ahead, or a switch's stand-in for an unknown one", () => {
    // A relaunch or a move to an account with room stands in its own past moment.
    expect(limitAt(RESET)).toBeNull()
    expect(limitAt(RESET + 1)).toBeNull()
    // A move to a same-home account itself out of quota stands in that account's later reset.
    const moved = { ...claude, resetsAt: RESET + HOUR, limitedAccount: '' }
    expect(threadStatusLimit(idle, moved, [], START)).toBeNull()
    expect(threadStatusLimit(idle, moved, [codex], START)?.agent).toBe('codex')
  })
})

describe('threadStatusLimitNow', () => {
  const link = { sessionId: 'bot' }
  const reads = (cuts: Record<string, ThreadStatusCut | null>) => {
    const read = vi.fn((id: string) => cuts[id] ?? null)
    return { read, deps: { usageLimitOf: read, timeZone: TZ } }
  }

  it('reads no chat unless the workers are idle with nothing under them', () => {
    const { read, deps } = reads({ bot: claude })
    for (const extra of [
      { activity: 'working' as const },
      { activity: 'idle' as const, helpersRunning: true }
    ]) {
      const view = workerView({ liveSessions: ['w1'], ...extra })
      expect(threadStatusLimitNow(deps, link, view, START)).toBeNull()
    }
    expect(read).not.toHaveBeenCalled()
  })

  it("reads no worker once the thread's own chat names a limit, nor past one that can't", () => {
    const own = reads({ bot: claude, w1: codex })
    const named = threadStatusLimitNow(
      own.deps,
      link,
      workerView({ activity: 'idle', liveSessions: ['w1'] }),
      START
    )
    expect(named).toEqual({ agent: 'claude', resetsAt: RESET, timeZone: TZ })
    expect(own.read.mock.calls).toEqual([['bot']])
    const workers = reads({ w1: null, w2: codex })
    const view = workerView({ activity: 'idle', liveSessions: ['w1', 'w2'] })
    expect(threadStatusLimitNow(workers.deps, link, view, START)).toBeNull()
    expect(workers.read.mock.calls).toEqual([['bot'], ['w1']])
  })
})

describe('status lines with a usage limit', () => {
  it('says the reset the agent reported in the update and the stop line, in any host locale', () => {
    // A host whose default locale isn't English still says it in the same words.
    const Real = Intl.DateTimeFormat
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: wraps the real constructor, only defaulting its locale
    vi.spyOn(Intl, 'DateTimeFormat').mockImplementation(function (
      locales?: string | string[],
      options?: Intl.DateTimeFormatOptions
    ) {
      return new Real(locales ?? 'de-DE', options)
    } as typeof Intl.DateTimeFormat)
    const update = decideThreadStatus({
      now: START + 30 * MIN,
      eligible: true,
      fact: armed(),
      view: idle,
      held: false,
      limit: limitAt(START + 30 * MIN)
    })
    expect(update).toEqual({
      kind: 'post',
      text: 'Still open (30 min). Claude reported a usage limit that resets Dec 5, 2:00 AM PST.',
      stop: false
    })
    const stop = decideThreadStatus({
      now: START + 6 * HOUR,
      eligible: true,
      fact: armed({ lines: 1 }),
      view: idle,
      held: false,
      limit: limitAt(START + 6 * HOUR)
    })
    expect(stop).toEqual({
      kind: 'post',
      text: 'Pausing these automatic updates for now. Claude reported a usage limit that resets Dec 5, 2:00 AM PST.',
      stop: true
    })
  })
})

describe('savedLineNow with a usage limit', () => {
  // The stop line saved at the 6 h maximum, while the reset was still ahead.
  const savedAt = START + 6 * HOUR
  const stopFact = (): ThreadStatusFact => {
    const decided = decideThreadStatus({
      now: savedAt,
      eligible: true,
      fact: armed({ lines: 1 }),
      view: idle,
      held: false,
      limit: limitAt(savedAt)
    })
    if (decided.kind !== 'post') {
      throw new Error('expected the stop line')
    }
    const pending = { replyId: 'status-1', text: decided.text, at: savedAt, stop: true }
    return { ...armed({ lines: 1 }), pending }
  }
  const retry = (now: number, view: ThreadStatusView, bot: ThreadStatusCut | null) =>
    savedLineNow({
      now,
      fact: stopFact(),
      view,
      eligible: true,
      held: false,
      answerClear: true,
      cloudReady: true,
      mayHavePosted: true,
      limit: limitAt(now, view, bot)
    })

  it('sends a saved limit stop line again only while it still says what is true', () => {
    expect(retry(savedAt + MIN, idle, claude)).toBe('send')
    // Workers resumed, the limit cleared, or its reset passed: the line no longer holds.
    expect(retry(savedAt + MIN, { ...idle, activity: 'working' }, claude)).toBe('drop')
    expect(retry(savedAt + MIN, idle, null)).toBe('drop')
    expect(retry(savedAt + MIN, idle, { ...claude, resetsAt: savedAt + MIN })).toBe('drop')
    expect(retry(savedAt + MIN, idle, { ...claude, resetsAt: RESET + HOUR })).toBe('drop')
  })

  it('sends a saved limit update again only for the same reset', () => {
    const fact: ThreadStatusFact = {
      ...armed(),
      pending: {
        replyId: 'status-1',
        text: 'Still open (30 min). Claude reported a usage limit that resets Dec 5, 2:00 AM PST.',
        at: START + 30 * MIN,
        stop: false
      }
    }
    const now = START + 31 * MIN
    const input = {
      now,
      fact,
      view: idle,
      eligible: true,
      held: false,
      answerClear: true,
      cloudReady: true,
      mayHavePosted: true
    }
    expect(savedLineNow({ ...input, limit: limitAt(now) })).toBe('send')
    expect(savedLineNow({ ...input, limit: limitAt(now, idle, codex) })).toBe('drop')
    // After a restart, before the host has the cut again: dropped, never posted stale.
    expect(savedLineNow({ ...input, limit: null })).toBe('drop')
  })
})
