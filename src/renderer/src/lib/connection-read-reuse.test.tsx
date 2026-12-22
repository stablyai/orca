// @vitest-environment happy-dom
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ExecutionHostId } from '../../../shared/execution-host/execution-host'

type Call = { host: string; method: string; botId?: string }
const host = vi.hoisted((): { calls: Call[]; answer: (call: Call) => unknown } => ({
  calls: [],
  answer: () => undefined
}))
vi.mock('@/runtime/rpc/calls/runtime-rpc-call', () => ({
  callRuntimeRpc: async (
    target: { kind: string; environmentId?: string },
    method: string,
    params?: { botId?: string }
  ) => {
    const call = {
      host: target.environmentId ?? 'local',
      method,
      ...(params?.botId ? { botId: params.botId } : {})
    }
    host.calls.push(call)
    return host.answer(call)
  }
}))

import { notifyWebhooksChanged, useBotWebhooks } from '@/components/bots/webhooks/use-webhook-data'
import { useAppStore } from '@/store'
import { botGitHubCalls } from './bot-connector-host-calls'
import {
  awaitGitHubChange,
  refreshBotGitHub,
  stopAwaitingGitHub,
  useBotGitHub
} from './bot-github-state'
import { refreshBotSlack, useBotSlack } from './bot-slack-state'
import { emitBotsChangedWindowEvent } from './bots-changed-window-event'
import { useConnectorSetupOpen } from './connector-setup-open'

const MINUTE = 60_000
const LOCAL = 'local' as const
const SERVER = 'runtime:server' as const
const BOT = { hostId: LOCAL, id: 'bot-1' }

const signIn = (userId: string | null): void =>
  useAppStore.setState({
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only the account's id is read.
    orcaProfileAuthStatus: (userId ? { cloud: { userId } } : {}) as never
  })

const github = (login: string) => ({
  ok: true,
  value: { v: 1, user: { userId: login, login }, installations: [], installUrl: 'https://x.test/i' }
})
const installed = { state: 'installed', teamId: 'T1', appId: 'A1', botUserId: 'U1' }
const hook = { hookId: 'h1', state: 'live', pendingCalls: 0 }
let account = 'ada'
const settledAnswer = ({ method }: Call): unknown =>
  method === 'bots.slack.state'
    ? { ok: true, value: installed }
    : method === 'webhooks.list'
      ? { hooks: [hook] }
      : github(account)

const asked = (method: string): number => host.calls.filter((call) => call.method === method).length
const flush = (): Promise<void> => act(async () => void (await vi.advanceTimersByTimeAsync(0)))
const pass = (ms: number): Promise<void> =>
  act(async () => void (await vi.advanceTimersByTimeAsync(ms)))

/** Shows a surface until its answer is in, then leaves it; what it showed at first and at last. */
async function visit<T>(use: () => T): Promise<{ first: T; last: T }> {
  const seen: T[] = []
  const view = renderHook(() => {
    const value = use()
    seen.push(value)
    return value
  })
  await flush()
  const last = view.result.current
  view.unmount()
  return { first: seen[0]!, last }
}

const visitGitHub = (hostId: ExecutionHostId = LOCAL) => visit(() => useBotGitHub(hostId))
const visitSlack = (id = BOT.id, hostId: ExecutionHostId = LOCAL) => {
  const bot = { hostId, id }
  return visit(() => useBotSlack(bot))
}
const webhookBot = { kind: 'local' } as const
const useLocalGitHub = () => useBotGitHub(LOCAL)
const useLocalSlack = () => useBotSlack(BOT)
const useLocalWebhooks = () => useBotWebhooks(webhookBot, BOT.id)

beforeEach(async () => {
  vi.useFakeTimers({ now: Date.UTC(2026, 11, 1, 12) })
  // Past what the last test read.
  vi.setSystemTime(Date.now() + (testDay += 1) * 24 * 60 * MINUTE)
  account = 'ada'
  host.answer = settledAnswer
  signIn('ada')
  host.calls.length = 0
})
let testDay = 0
afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

describe.each([
  ['GitHub', 'bots.github.state', useLocalGitHub],
  ['Slack', 'bots.slack.state', useLocalSlack],
  ['webhooks', 'webhooks.list', useLocalWebhooks]
])('%s', (_name, method, useRead) => {
  const show = () => visit<{ status: string }>(useRead)

  it('is asked for once in five minutes, and shows at once meanwhile', async () => {
    await show()
    await pass(4 * MINUTE)
    const again = await show()
    expect(asked(method)).toBe(1)
    expect(again.first).toEqual(again.last)
    expect(again.first).toMatchObject({ status: 'ready' })
    await pass(MINUTE)
    await show()
    expect(asked(method)).toBe(2)
  })

  it('is asked for again after a failure', async () => {
    host.answer = () => {
      throw new Error('offline')
    }
    await show()
    host.answer = settledAnswer
    await show()
    expect(asked(method)).toBe(2)
    await pass(6 * MINUTE)
    host.answer = () => {
      throw new Error('offline')
    }
    await show()
    host.answer = settledAnswer
    await show()
    expect(asked(method)).toBe(4)
  })

  it('is asked for again when its own computer tells of a change, not another’s', async () => {
    await show()
    act(() => {
      emitBotsChangedWindowEvent(SERVER, { kinds: ['settings'] })
      emitBotsChangedWindowEvent(LOCAL, { kinds: ['status', 'chats', 'items', 'workers'] })
    })
    await show()
    expect(asked(method)).toBe(1)
    act(() => emitBotsChangedWindowEvent(LOCAL, { kinds: ['settings'] }))
    await show()
    expect(asked(method)).toBe(2)
  })

  it('is asked for again after signing out and in, even as the same account', async () => {
    await show()
    act(() => signIn(null))
    act(() => signIn('ada'))
    await show()
    expect(asked(method)).toBe(2)
  })

  it('never shows one account’s answer to another', async () => {
    await show()
    act(() => signIn('grace'))
    host.answer = () => new Promise(() => {})
    const { first, last } = await show()
    expect([first, last]).toEqual([{ status: 'loading' }, { status: 'loading' }])
  })

  it('drops an answer still out when the account changes, and asks as the new one', async () => {
    let land = (): void => {}
    host.answer = (call) => new Promise((resolve) => (land = () => resolve(settledAnswer(call))))
    const view = renderHook((): { status: string } => useRead())
    await flush()
    const landOld = land
    act(() => signIn('grace'))
    await flush()
    landOld()
    await flush()
    expect(view.result.current.status).toBe('loading')
    await pass(1_000)
    land()
    await flush()
    expect(view.result.current.status).toBe('ready')
    expect(asked(method)).toBe(2)
  })
})

describe('connector reads', () => {
  it('are asked for again right after a change made here, and by whoever asks outright', async () => {
    await visitGitHub()
    await visitSlack()
    await botGitHubCalls(LOCAL).users({ query: 'a' })
    await visitGitHub()
    expect(asked('bots.github.state')).toBe(1)
    await botGitHubCalls(LOCAL).unlink()
    await visitGitHub()
    await visitSlack()
    expect([asked('bots.github.state'), asked('bots.slack.state')]).toEqual([2, 2])
    await act(async () => void (await refreshBotGitHub(LOCAL)))
    expect(asked('bots.github.state')).toBe(3)
  })

  it('are asked for again when the one just asked for outright failed', async () => {
    await visitGitHub()
    await visitSlack()
    host.answer = () => {
      throw new Error('offline')
    }
    await act(async () => void (await Promise.all([refreshBotGitHub(LOCAL), refreshBotSlack(BOT)])))
    host.answer = settledAnswer
    await visitGitHub()
    await visitSlack()
    expect([asked('bots.github.state'), asked('bots.slack.state')]).toEqual([3, 3])
  })

  it('do not trust an answer asked for before a change that landed after it', async () => {
    let land = (): void => {}
    host.answer = (call) =>
      call.method === 'bots.github.unlink'
        ? { ok: true }
        : new Promise((resolve) => (land = () => resolve(github('before'))))
    const read = refreshBotGitHub(LOCAL)
    await botGitHubCalls(LOCAL).unlink()
    land()
    await act(async () => void (await read))
    host.answer = settledAnswer
    await visitGitHub()
    expect(asked('bots.github.state')).toBe(2)
  })

  it('stay live while a setup is open, and once more after it closes', async () => {
    await visitGitHub()
    // As a dialog mounts: its own effect after its content's.
    const setup = renderHook(() => {
      useBotGitHub(LOCAL)
      useConnectorSetupOpen(true)
    })
    await flush()
    expect(asked('bots.github.state')).toBe(2)
    await visitGitHub()
    expect(asked('bots.github.state')).toBe(3)
    setup.unmount()
    await visitGitHub()
    await visitGitHub()
    expect(asked('bots.github.state')).toBe(4)
  })

  it('do not join a read still out from before a setup opened', async () => {
    host.answer = () => new Promise(() => {})
    void refreshBotGitHub(LOCAL)
    void refreshBotSlack(BOT)
    const setup = renderHook(() => useConnectorSetupOpen(true))
    await visitGitHub()
    await visitSlack()
    expect([asked('bots.github.state'), asked('bots.slack.state')]).toEqual([2, 2])
    setup.unmount()
  })

  it('stay live while a change at the provider is waited for', async () => {
    await visitGitHub()
    const waiting = awaitGitHubChange(LOCAL)
    await visitGitHub()
    expect(asked('bots.github.state')).toBe(2)
    stopAwaitingGitHub(LOCAL, waiting)
  })

  it('stay live for a Slack setup left halfway', async () => {
    host.answer = () => ({
      ok: true,
      value: { ...installed, teams: [installed, { state: 'uncertain', teamId: 'T2' }] }
    })
    await visitSlack()
    await visitSlack()
    expect(asked('bots.slack.state')).toBe(2)
  })

  it('are kept per bot and per computer', async () => {
    await visitSlack('bot-1')
    await visitSlack('bot-2')
    await visitSlack('bot-1', SERVER)
    await visitGitHub(SERVER)
    await visitSlack('bot-1')
    expect(host.calls).toEqual([
      { host: 'local', method: 'bots.slack.state', botId: 'bot-1' },
      { host: 'local', method: 'bots.slack.state', botId: 'bot-2' },
      { host: 'server', method: 'bots.slack.state', botId: 'bot-1' },
      { host: 'server', method: 'bots.github.state' }
    ])
  })
})

describe('webhooks', () => {
  it('on screen are asked for every five minutes, and every 30 seconds while one is under way', async () => {
    const view = renderHook(() => useBotWebhooks(webhookBot, BOT.id))
    await flush()
    await pass(4.9 * MINUTE)
    expect(asked('webhooks.list')).toBe(1)
    host.answer = () => ({ hooks: [{ ...hook, pendingCalls: 1 }] })
    await pass(MINUTE)
    expect(asked('webhooks.list')).toBe(3)
    view.unmount()
  })

  it('on screen are asked for at once after a change here or a run', async () => {
    const view = renderHook(() => useBotWebhooks(webhookBot, BOT.id))
    await flush()
    await pass(MINUTE)
    act(() => notifyWebhooksChanged(webhookBot))
    await flush()
    expect(asked('webhooks.list')).toBe(2)
    await pass(MINUTE)
    act(() => emitBotsChangedWindowEvent(LOCAL, { kinds: ['automations'] }))
    await flush()
    expect(asked('webhooks.list')).toBe(3)
    view.unmount()
  })
})
