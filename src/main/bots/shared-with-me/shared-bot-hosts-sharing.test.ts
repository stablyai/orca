import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { SharedBotHosts } from './shared-bot-hosts'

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
