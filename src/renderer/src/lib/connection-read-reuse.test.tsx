// @vitest-environment happy-dom
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Bot } from '../../../shared/bot-types'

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

import { useAppStore } from '@/store'
import { useBotDiscord } from './bot-discord-state'
import {
  awaitGitHubChange,
  refreshBotGitHub,
  stopAwaitingGitHub,
  useBotGitHub
} from './bot-github-state'
import { useBotLinear } from './bot-linear-state'
import { useBotSlack } from './bot-slack-state'
import { publishBots } from './bot-catalog-snapshot'
import { emitBotsChangedWindowEvent } from './bots-changed-window-event'
import { type SetupConnector, useConnectorSetupOpen } from './connector-setup-open'

const MINUTE = 60_000
const LOCAL = 'local' as const
const SERVER = 'runtime:server' as const
const BOT = { hostId: LOCAL, id: 'bot-1' }

const signIn = (userId: string | null): void =>
  useAppStore.setState({
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only the account's id is read.
    orcaProfileAuthStatus: (userId ? { cloud: { userId } } : {}) as never
  })

const github = {
  account: { userId: '1', login: 'ada' },
  installations: [{ installationId: '1', accountLogin: 'acme', repositories: null }],
  installUrl: 'https://x.test/i'
}
const slack = { state: 'installed', teamId: 'T1', appId: 'A1', botUserId: 'U1' }
const space = { workspaceId: 'w1', installed: true }
const linear = { workspaces: [space] }
const guild = { guildId: 'g1', installed: true, joined: true }
const discord = { accounts: [{ userId: '1' }], guilds: [guild] }
const none: Record<string, unknown> = {
  'bots.github.state': { ok: true, value: { ...github, account: null, installations: [] } },
  'bots.slack.state': { ok: true, value: { state: 'not_created' } },
  'bots.linear.state': { ok: true, value: { workspaces: [] } },
  'bots.discord.state': { ok: true, value: { accounts: [], guilds: [] } }
}
const healthy: Record<string, unknown> = {
  'bots.github.state': { ok: true, value: github },
  'bots.slack.state': { ok: true, value: slack },
  'bots.linear.state': { ok: true, value: linear },
  'bots.discord.state': { ok: true, value: discord }
}
const answerHealthy = ({ method }: Call): unknown => healthy[method]
const answerNever = (): Promise<never> => new Promise(() => {})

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

const READS: Record<string, { method: string; useRead: () => { status: string } }> = {
  GitHub: { method: 'bots.github.state', useRead: () => useBotGitHub(LOCAL) },
  Slack: { method: 'bots.slack.state', useRead: () => useBotSlack(BOT) },
  Linear: { method: 'bots.linear.state', useRead: () => useBotLinear(LOCAL) },
  Discord: { method: 'bots.discord.state', useRead: () => useBotDiscord(LOCAL) }
}
const { method: GITHUB, useRead: useGitHub } = READS.GitHub!
const focusWindow = (): Promise<void> =>
  act(async () => void window.dispatchEvent(new Event('focus')))

let testDay = 0
beforeEach(() => {
  // Past what the last test read.
  vi.useFakeTimers({ now: Date.UTC(2026, 11, ++testDay) })
  host.answer = answerHealthy
  signIn('ada')
  publishBots([], { threadReplies: false, webhooks: undefined })
  host.calls.length = 0
})
afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

describe.each(Object.entries(READS))('a healthy %s answer', (_name, { method, useRead }) => {
  it('is kept for five minutes, on a new look and on a return to the window', async () => {
    await visit(useRead)
    await pass(4 * MINUTE)
    const again = await visit(useRead)
    expect(again.first).toMatchObject({ status: 'ready' })
    const view = renderHook(() => useRead())
    await focusWindow()
    expect(asked(method)).toBe(1)
    await pass(MINUTE)
    await focusWindow()
    expect(asked(method)).toBe(2)
    view.unmount()
    // A clock set back does not stretch it.
    vi.setSystemTime(Date.now() - 60 * MINUTE)
    await visit(useRead)
    expect(asked(method)).toBe(3)
  })

  it('is asked for again when its own computer tells of a change, not another’s', async () => {
    await visit(useRead)
    emitBotsChangedWindowEvent(SERVER, { kinds: ['settings'] })
    emitBotsChangedWindowEvent(LOCAL, { kinds: ['status', 'chats', 'items', 'workers'] })
    await visit(useRead)
    expect(asked(method)).toBe(1)
    emitBotsChangedWindowEvent(LOCAL, { kinds: ['settings'] })
    await visit(useRead)
    expect(asked(method)).toBe(2)
  })

  it('is asked for again after signing out and in, and never shows to another account', async () => {
    await visit(useRead)
    signIn(null)
    signIn('ada')
    await visit(useRead)
    expect(asked(method)).toBe(2)
    const view = renderHook(() => useRead())
    host.answer = answerNever
    act(() => signIn('grace'))
    const { first } = await visit(useRead)
    expect([view.result.current, first]).toEqual([{ status: 'loading' }, { status: 'loading' }])
    view.unmount()
  })
})

it.each([
  ['GitHub', 'not installed', { ...github, installations: [] }],
  ['GitHub', 'refused', { ...github, ipAllowListBlocked: true }],
  ['GitHub', 'signed out on the computer', { ...github, gh: 'signed-out' }],
  ['GitHub', 'failed', null],
  ['Slack', 'out of date', { ...slack, updateNeeded: true }],
  ['Slack', 'half set up', { ...slack, teams: [{ state: 'uncertain', teamId: 'T2' }] }],
  ['Slack', 'failed', null],
  ['Linear', 'not installed', { workspaces: [space, { ...space, installed: false }] }],
  ['Discord', 'not linked', { ...discord, accounts: [] }],
  ['Discord', 'not joined', { ...discord, guilds: [{ ...guild, joined: false }] }]
])('%s %s is asked for on every look and return', async (name, _state, value) => {
  const { method, useRead } = READS[name]!
  host.answer = () => (value ? { ok: true, value } : { ok: false, error: 'offline' })
  await visit(useRead)
  const view = renderHook(() => useRead())
  await flush()
  expect(asked(method)).toBe(2)
  host.answer = answerHealthy
  await focusWindow()
  expect(asked(method)).toBe(2)
  await pass(MINUTE)
  await focusWindow()
  await pass(MINUTE)
  await focusWindow()
  expect(asked(method)).toBe(3)
  view.unmount()
})

it('an answer without a workspace or server a bot is connected to is never kept', async () => {
  const connected = {
    ...BOT,
    slackApps: [{ teamId: 'T1' }, { teamId: 'T2' }],
    linearWorkspaces: [{ workspaceId: 'w2' }],
    discordServers: [{ guildId: 'g2' }],
    github: {}
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only where the bot is connected is read.
  publishBots([connected as unknown as Bot])
  for (const { useRead } of [READS.Slack!, READS.Linear!, READS.Discord!]) {
    await visit(useRead)
    await visit(useRead)
  }
  host.answer = (call) => none[call.method]
  await visit(useGitHub)
  await visit(useGitHub)
  publishBots([])
  expect(host.calls).toHaveLength(8)
})

it('an answer read before the computer lists its bots is never kept', async () => {
  const remote = { ...BOT, hostId: SERVER }
  for (const useRead of [
    () => useBotSlack(remote),
    () => useBotLinear(SERVER),
    () => useBotDiscord(SERVER)
  ]) {
    await visit<unknown>(useRead)
    await visit<unknown>(useRead)
  }
  expect(host.calls).toHaveLength(6)
})

it('an answer asked for before a change that landed after it is not kept', async () => {
  let land = (): void => {}
  host.answer = (call) => new Promise((resolve) => (land = () => resolve(answerHealthy(call))))
  const read = refreshBotGitHub(LOCAL)
  emitBotsChangedWindowEvent(LOCAL, { kinds: ['settings'] })
  land()
  await act(async () => void (await read))
  host.answer = answerHealthy
  await visit(useGitHub)
  expect(asked(GITHUB)).toBe(2)
})

const CONNECTORS: Record<string, SetupConnector> = {
  Slack: 'slack',
  GitHub: 'github',
  Linear: 'linear',
  Discord: 'discord'
}
describe.each(Object.entries(CONNECTORS))('%s setups', (name, connector) => {
  const { method, useRead } = READS[name]!

  it('keep nothing set up, until one was started here in the last ten minutes', async () => {
    host.answer = (call) => none[call.method]
    await visit(useRead)
    await visit(useRead)
    expect(asked(method)).toBe(1)
    // Another connector's counts too: a bot may have more than one under way.
    renderHook(() => useConnectorSetupOpen('lark', true)).unmount()
    await visit(useRead)
    await visit(useRead)
    expect(asked(method)).toBe(3)
    await pass(10 * MINUTE)
    // The command line, a bot or another window: their computer tells of it.
    emitBotsChangedWindowEvent(LOCAL, { kinds: ['settings'] })
    await visit(useRead)
    await visit(useRead)
    expect(asked(method)).toBe(5)
    await pass(10 * MINUTE)
    await visit(useRead)
    await visit(useRead)
    expect(asked(method)).toBe(6)
  })

  it('keep nothing while open and for ten minutes after, also on a return to the window', async () => {
    await visit(useRead)
    // As a dialog mounts: its own effect after its content's.
    const setup = renderHook(() => {
      useRead()
      useConnectorSetupOpen(connector, true)
    })
    await flush()
    expect(asked(method)).toBe(2)
    await pass(11 * MINUTE)
    await visit(useRead)
    await visit(useRead)
    expect(asked(method)).toBe(4)
    setup.unmount()
    const view = renderHook(() => useRead())
    await flush()
    expect(asked(method)).toBe(5)
    await pass(9 * MINUTE)
    await focusWindow()
    expect(asked(method)).toBe(6)
    await pass(MINUTE)
    await focusWindow()
    expect(asked(method)).toBe(6)
    view.unmount()
  })
})

it('nothing is kept while a change at the provider is waited for, nor just after', async () => {
  await visit(useGitHub)
  const waiting = awaitGitHubChange(LOCAL)
  await visit(useGitHub)
  expect(asked(GITHUB)).toBe(2)
  stopAwaitingGitHub(LOCAL, waiting)
  await visit(useGitHub)
  expect(asked(GITHUB)).toBe(3)
})

it('answers are kept per bot and per computer', async () => {
  const other = { ...BOT, id: 'bot-2' }
  const remote = { ...BOT, hostId: SERVER }
  for (const bot of [BOT, other, remote, BOT]) {
    await visit(() => useBotSlack(bot))
  }
  expect(host.calls.map((call) => [call.host, call.botId])).toEqual([
    ['local', 'bot-1'],
    ['local', 'bot-2'],
    ['server', 'bot-1']
  ])
})

const usePage = (): void => {
  useBotSlack(BOT)
  useBotGitHub(LOCAL)
  useBotLinear(LOCAL)
  useBotDiscord(LOCAL)
}

it('a return asks at once after a setup closed, then once a minute', async () => {
  const view = renderHook(() => usePage())
  await flush()
  await pass(10_000)
  renderHook(() => useConnectorSetupOpen('github', true)).unmount()
  host.calls.length = 0
  for (let back = 0; back < 6; back++) {
    await focusWindow()
    await pass(10_000)
  }
  expect(host.calls.map((call) => call.method)).toEqual([GITHUB])
  await focusWindow()
  expect(asked(GITHUB)).toBe(2)
  view.unmount()
})

it('returns ask about one of several failed answers a minute, each in turn', async () => {
  host.answer = () => ({ ok: false, error: 'offline' })
  const view = renderHook(() => usePage())
  await flush()
  host.calls.length = 0
  for (let back = 0; back < 4; back++) {
    await pass(MINUTE)
    await focusWindow()
    await focusWindow()
  }
  expect(host.calls).toHaveLength(4)
  expect(new Set(host.calls.map((call) => call.method)).size).toBe(4)
  view.unmount()
})

// Requests of a page showing every connector: 12 looks 20 seconds apart, then 20 returns to it 3
// minutes apart. Before answers were kept: 48 and 20, the returns all for Slack.
it.each([
  ['one connector', ['Slack']],
  ['two connectors', ['Slack', 'GitHub']],
  ['four connectors', ['Slack', 'GitHub', 'Linear', 'Discord']]
])('%s: looks and returns ask no more than they have to', async (_name, has) => {
  const set = has.map((name) => READS[name]!.method)
  host.answer = ({ method }) => (set.includes(method) ? healthy : none)[method]
  for (let look = 0; look < 12; look++) {
    await visit(usePage)
    await pass(20_000)
  }
  expect(host.calls).toHaveLength(4)
  const view = renderHook(() => usePage())
  await flush()
  host.calls.length = 0
  for (let back = 0; back < 20; back++) {
    await pass(3 * MINUTE)
    await focusWindow()
  }
  expect(host.calls.length).toBeLessThanOrEqual(20)
  // Each in turn, so none stays old on a page left open.
  for (const { method } of Object.values(READS)) {
    expect(asked(method)).toBeGreaterThanOrEqual(4)
  }
  view.unmount()
})
