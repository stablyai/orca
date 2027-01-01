import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type * as BotHosts from '@/lib/bot-hosts'
import { replaceRuntimeEnvironmentRevisions } from '@/runtime/rpc/environment-revisions/runtime-environment-revision'
import { createBotHostRead } from './bot-host-read-store'

// Only the transport is stubbed: each call waits on a deferred the test settles.
type Call = {
  method: string
  options: unknown
  resolve: (v: unknown) => void
  reject: (e: unknown) => void
}
const calls: Call[] = []
type BotHostsModule = typeof BotHosts
vi.mock('@/lib/bot-hosts', async (importOriginal) => ({
  ...(await importOriginal<BotHostsModule>()),
  callBotRpc: (_bot: unknown, method: string, _params: unknown, options: unknown) =>
    new Promise((resolve, reject) => calls.push({ method, options, resolve, reject }))
}))

const bot = { hostId: 'local' as const, id: 'b1' }
const KEY = 'local\u0000b1'
let clock = 0

function makeRead() {
  return createBotHostRead(
    'bots.activity',
    ({ activity }, authority) => ({ n: activity.readAt, authority }),
    'read failed',
    ['automations']
  )
}

const flush = async (): Promise<void> => {
  for (let i = 0; i < 5; i += 1) {
    await Promise.resolve()
  }
}

beforeEach(() => {
  calls.length = 0
  clock = 0
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  vi.spyOn(performance, 'now').mockImplementation(() => clock)
  vi.spyOn(console, 'error').mockImplementation(() => {})
})
afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

const advance = (ms: number): void => {
  clock += ms
  vi.advanceTimersByTime(ms)
}

describe('requestSettled', () => {
  it('is not decided by a read already running, only by the one after it', async () => {
    const read = makeRead()
    read.subscribe(bot, () => {})
    read.request(bot)
    await flush()
    expect(calls).toHaveLength(1)
    let settled: unknown = null
    void read.requestSettled(bot).then((s) => (settled = s))
    calls[0].resolve({ activity: { readAt: 1 } })
    await flush()
    // The earlier read publishes, but cannot settle an ask made while it ran.
    expect(read.snapshot(KEY)?.n).toBe(1)
    expect(settled).toBeNull()
    expect(calls).toHaveLength(2)
    calls[1].resolve({ activity: { readAt: 2 } })
    await flush()
    expect(settled).toEqual({ ok: true, value: { n: 2, authority: { kind: 'local' } } })
  })

  it('ends uncertain at its own deadline behind a read that never returns', async () => {
    const read = makeRead()
    read.subscribe(bot, () => {})
    read.request(bot)
    await flush()
    let settled: unknown = null
    void read.requestSettled(bot).then((s) => (settled = s))
    advance(14_999)
    await flush()
    expect(settled).toBeNull()
    advance(1)
    await flush()
    expect(settled).toEqual({ ok: false })
    // The predecessor and the trailing read landing later change nothing.
    calls[0].resolve({ activity: { readAt: 1 } })
    await flush()
    calls[1].resolve({ activity: { readAt: 2 } })
    await flush()
    expect(settled).toEqual({ ok: false })
    expect(read.snapshot(KEY)?.n).toBe(2)
  })

  it('ends uncertain when the last surface closes, and a new entry inherits nothing', async () => {
    const read = makeRead()
    const close = read.subscribe(bot, () => {})
    let settled: unknown = null
    void read.requestSettled(bot).then((s) => (settled = s))
    await flush()
    close()
    await flush()
    expect(settled).toEqual({ ok: false })
    read.subscribe(bot, () => {})
    let fresh: unknown = null
    void read.requestSettled(bot).then((s) => (fresh = s))
    await flush()
    // The old read's late answer belongs to the disposed entry.
    calls[0].resolve({ activity: { readAt: 9 } })
    await flush()
    expect(fresh).toBeNull()
    calls[1].resolve({ activity: { readAt: 10 } })
    await flush()
    expect(fresh).toMatchObject({ ok: true, value: { n: 10 } })
    advance(15_000)
    await flush()
    expect(fresh).toMatchObject({ ok: true })
  })
})

describe('read authority', () => {
  it('sends the revision it captured before the read, and records it', async () => {
    replaceRuntimeEnvironmentRevisions([{ id: 'env-a', createdAt: 1, pairingRevision: 11 }])
    const read = makeRead()
    const remote = { hostId: 'runtime:env-a' as const, id: 'b1' }
    read.subscribe(remote, () => {})
    read.request(remote)
    await flush()
    replaceRuntimeEnvironmentRevisions([{ id: 'env-a', createdAt: 1, pairingRevision: 22 }])
    expect(calls[0].options).toEqual({ expectedEnvironmentPairingRevision: 11 })
    calls[0].resolve({ activity: { readAt: 1 } })
    await flush()
    expect(read.snapshot('runtime:env-a\u0000b1')?.authority).toEqual({
      kind: 'environment',
      environmentId: 'env-a',
      pairingRevision: 11
    })
  })

  it('marks background requestSettled and background request reads with wake: false unless coalesced with a foreground ask', async () => {
    replaceRuntimeEnvironmentRevisions([{ id: 'env-a', createdAt: 1, pairingRevision: 11 }])
    const read = makeRead()
    const remote = { hostId: 'runtime:env-a' as const, id: 'b1' }
    read.subscribe(remote, () => {})
    void read.requestSettled(remote, undefined, undefined, { background: true })
    await flush()
    expect(calls[0].options).toEqual({
      expectedEnvironmentPairingRevision: 11,
      background: true,
      wake: false
    })
    calls[0].resolve({ activity: { readAt: 1 } })
    await flush()

    // Background request (e.g., items-only notice) also sends background + wake: false.
    read.request(remote, null, { background: true })
    await flush()
    expect(calls[1].options).toEqual({
      expectedEnvironmentPairingRevision: 11,
      background: true,
      wake: false
    })
    calls[1].resolve({ activity: { readAt: 2 } })
    await flush()

    // Foreground request coalesced with a background ask keeps normal foreground options.
    void read.requestSettled(remote, undefined, undefined, { background: true })
    read.request(remote)
    await flush()
    expect(calls[2].options).toEqual({ expectedEnvironmentPairingRevision: 11 })
    calls[2].resolve({ activity: { readAt: 3 } })
    await flush()
  })
})
