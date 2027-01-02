import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { SharedBotHosts } from './shared-bot-hosts'
import { SharedBotReadPace, type SharedBotReadPaceDeps } from './shared-bot-read-pace'

const dirs: string[] = []
afterEach(() => {
  for (const dir of dirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true })
  }
})

describe('an account switch while a shares read is out', () => {
  it('drops the last account’s answer: no share or home is added, removed or accepted from it', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'shared-bot-sharing-'))
    dirs.push(dir)
    const share = (shareId: string) => ({
      shareId,
      botId: `bot-${shareId}`,
      botName: 'Ivy',
      ownerName: 'Jinwoo Hong',
      hostOnline: false,
      state: 'ready' as const,
      held: []
    })
    let account = 'ada'
    let answerLate: () => void = () => {}
    const late = new Promise<void>((resolve) => {
      answerLate = resolve
    })
    const lists = [
      async () => [share('share-1')],
      async () => {
        await late
        return [share('share-2')]
      },
      async () => null
    ]
    const accepted: string[] = []
    const hosts = new SharedBotHosts({
      userDataPath: dir,
      account: () => account,
      cloud: () => ({
        mine: async () => {
          const shares = await lists.shift()!()
          return shares
            ? { ok: true as const, value: { v: 1 as const, shares } }
            : { ok: false as const, status: null, error: null, retryAfterMs: null }
        },
        accept: async (shareId) => {
          accepted.push(shareId)
          return { ok: true, value: { status: 'queued' } }
        },
        decline: async () => ({ ok: true, value: { status: 'declined' } }),
        hold: async () => ({ ok: true, value: { status: 'held' } })
      }),
      publish: () => {},
      now: () => 0
    })
    try {
      await hosts.refresh()
      const kept = hosts.views()
      expect(kept.map((view) => view.shareId)).toEqual(['share-1'])
      const keptAccepts = accepted.length

      const outstanding = hosts.refresh()
      await vi.waitFor(() => expect(lists).toHaveLength(1))
      account = 'grace'
      void hosts.refresh()
      answerLate()
      await outstanding

      // That read was share-1's one wait for its offer, so only its connecting state ends.
      const settled = ({ accepting: _accepting, ...view }: (typeof kept)[number]) => view
      expect(hosts.views().map(settled)).toEqual(kept.map(settled))
      expect(accepted).toHaveLength(keptAccepts)
    } finally {
      hosts.stop()
      await hosts.flushed()
    }
  })
})

describe('a share list read that fails while the invite wake is up', () => {
  it.each([
    [404, null, true],
    [503, 'unavailable', true],
    [404, 'not_found', false]
  ])('is read again by itself (%s %s)', async (status, error, sharing) => {
    vi.useFakeTimers()
    const dir = mkdtempSync(join(tmpdir(), 'shared-bot-sharing-'))
    dirs.push(dir)
    const invite = {
      shareId: 'share-1',
      botId: 'bot-1',
      botName: 'Ivy',
      ownerName: 'Ada',
      hostOnline: true,
      state: 'needs-accept' as const,
      held: []
    }
    const answers = [
      { ok: true as const, value: { v: 1 as const, shares: [] } },
      { ok: false as const, status, error, retryAfterMs: null }
    ]
    let reads = 0
    const hosts = new SharedBotHosts({
      userDataPath: dir,
      account: () => 'ada',
      cloud: () => ({
        mine: async () => {
          reads += 1
          return answers.shift() ?? { ok: true, value: { v: 1, shares: [invite] } }
        },
        accept: async () => ({ ok: true, value: { status: 'queued' } }),
        decline: async () => ({ ok: true, value: { status: 'declined' } }),
        hold: async () => ({ ok: true, value: { status: 'held' } })
      }),
      invites: { up: true, listen: () => () => {} },
      random: () => 0,
      publish: () => {}
    })
    try {
      await hosts.refresh()
      await vi.advanceTimersByTimeAsync(60 * 60_000)
      expect(reads).toBe(1)

      await hosts.refresh()
      expect(hosts.state().sharing).toBe(sharing)
      await vi.advanceTimersByTimeAsync(10 * 60_000)
      expect(hosts.state().requests?.map((request) => request.shareId)).toEqual(['share-1'])
      expect(hosts.state().sharing).toBe(true)

      await vi.advanceTimersByTimeAsync(60 * 60_000)
      expect(reads).toBe(3)
    } finally {
      hosts.stop()
      await hosts.flushed()
      vi.useRealTimers()
    }
  })
})

describe('the retry after a failed read', () => {
  const MINUTE = 60_000
  const failed = { ok: false as const, retryAfterMs: null }
  afterEach(() => {
    vi.useRealTimers()
  })

  /** A pace over an open wake, with the minutes its reads began at. */
  function paced(deps: Partial<SharedBotReadPaceDeps> = {}) {
    vi.useFakeTimers({ now: 0 })
    const reads: number[] = []
    let wake: Parameters<NonNullable<SharedBotReadPaceDeps['invites']>['listen']>[0] = () => {}
    const invites = {
      up: true,
      listen: (listener: typeof wake) => {
        wake = listener
        return () => true
      }
    }
    const pace = new SharedBotReadPace({
      invites,
      nextReadMs: (idleMs) => idleMs,
      now: () => Date.now(),
      random: () => 0,
      read: () => {
        pace.began()
        reads.push(Date.now() / MINUTE)
      },
      ...deps
    })
    return {
      pace,
      reads,
      line: (event: 'opened' | 'closed') => {
        invites.up = event === 'opened'
        wake(event)
      },
      settle: (answer: Parameters<typeof pace.settled>[0]) => {
        pace.began()
        pace.settled(answer)
      },
      pass: (minutes: number) => vi.advanceTimersByTime(minutes * MINUTE)
    }
  }

  it.each([
    [0, null, 10],
    [0.5, null, 10.5],
    [1, null, 11],
    [0.5, 5 * MINUTE, 10.5],
    [0.5, 20 * MINUTE, 20.5]
  ])('spreads over a minute past its floor (%s, %s)', (random, retryAfterMs, at) => {
    const { reads, settle, pass } = paced({ random: () => random })
    settle({ ok: false, retryAfterMs })
    pass(60)
    expect(reads).toEqual([at])
  })

  it.each([0, 30_000])('leaves a sooner read as it is (%s ms)', (soonMs) => {
    const { reads, settle, pass } = paced({ nextReadMs: () => soonMs, random: () => 1 })
    settle({ ok: false, retryAfterMs: 20 * MINUTE })
    pass(60)
    expect(reads).toEqual([soonMs / MINUTE])
  })

  it('stays when it was due while the line closes, and comes sooner once it opens', () => {
    const closing = paced()
    closing.settle(failed)
    closing.pass(9)
    closing.line('closed')
    closing.pass(1)
    expect(closing.reads).toEqual([10])
    closing.pace.stop()

    const opening = paced({ random: () => 0.5 })
    opening.settle({ ok: true })
    opening.pass(1)
    opening.settle(failed)
    opening.pass(1)
    opening.line('closed')
    opening.line('opened')
    opening.pass(1)
    expect(opening.reads).toEqual([2.5])
    opening.pace.stop()

    const answered = paced()
    answered.settle({ ok: true })
    answered.pass(1)
    answered.line('closed')
    answered.line('opened')
    answered.pass(60)
    expect(answered.reads).toEqual([])
  })

  it('is forgotten on stop, as the last good read is', () => {
    const failing = paced()
    failing.settle(failed)
    failing.pace.stop()
    failing.pace.start()
    failing.line('closed')
    failing.pass(10)
    expect(failing.reads).toEqual([10])

    const good = paced()
    good.settle({ ok: true })
    good.pace.stop()
    good.pace.start()
    good.line('opened')
    good.pass(1)
    expect(good.reads).toEqual([0])
  })

  it('is not made signed out', async () => {
    vi.useFakeTimers()
    const dir = mkdtempSync(join(tmpdir(), 'shared-bot-sharing-'))
    dirs.push(dir)
    let reads = 0
    const unused = async () => ({
      ok: false as const,
      status: 500,
      error: null,
      retryAfterMs: null
    })
    const hosts = new SharedBotHosts({
      userDataPath: dir,
      account: () => null,
      cloud: () => ({
        mine: async () => {
          reads += 1
          return { ok: false, status: 401, error: 'signed_out', retryAfterMs: null }
        },
        accept: unused,
        decline: unused,
        hold: unused
      }),
      publish: () => {}
    })
    await hosts.refresh()
    await vi.advanceTimersByTimeAsync(60 * MINUTE)
    hosts.stop()
    await hosts.flushed()
    expect(reads).toBe(1)
  })
})
