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

import { notifyWebhooksChanged, useBotWebhooks } from '@/components/bots/webhooks/use-webhook-data'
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
const hook = { hookId: 'h1', state: 'live', pendingCalls: 0 }
const healthy: Record<string, unknown> = {
  'bots.github.state': { ok: true, value: github },
  'bots.slack.state': { ok: true, value: slack },
  'bots.linear.state': { ok: true, value: linear },
  'bots.discord.state': { ok: true, value: discord },
  'webhooks.list': { hooks: [hook] }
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

const webhookBot = { kind: 'local' } as const
const READS: Record<string, { method: string; useRead: () => { status: string } }> = {
  GitHub: { method: 'bots.github.state', useRead: () => useBotGitHub(LOCAL) },
  Slack: { method: 'bots.slack.state', useRead: () => useBotSlack(BOT) },
  Linear: { method: 'bots.linear.state', useRead: () => useBotLinear(LOCAL) },
  Discord: { method: 'bots.discord.state', useRead: () => useBotDiscord(LOCAL) },
  webhooks: { method: 'webhooks.list', useRead: () => useBotWebhooks(webhookBot, BOT.id) }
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
  it('is kept for five minutes, also when the window gets focus', async () => {
    await visit(useRead)
    await pass(4 * MINUTE)
    const again = await visit(useRead)
    expect(again.first).toMatchObject({ status: 'ready' })
    const view = renderHook(() => useRead())
    await focusWindow()
    expect(asked(method)).toBe(1)
    view.unmount()
    await pass(MINUTE)
    await visit(useRead)
    expect(asked(method)).toBe(2)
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
  ['GitHub', 'not linked', { ...github, account: null }],
  ['GitHub', 'not installed', { ...github, installations: [] }],
  ['GitHub', 'refused', { ...github, ipAllowListBlocked: true }],
  ['GitHub', 'signed out on the computer', { ...github, gh: 'signed-out' }],
  ['GitHub', 'failed', null],
  ['Slack', 'not installed', { state: 'not_created' }],
  ['Slack', 'out of date', { ...slack, updateNeeded: true }],
  ['Slack', 'half set up', { ...slack, teams: [{ state: 'uncertain', teamId: 'T2' }] }],
  ['Slack', 'failed', null],
  ['Linear', 'not linked', { workspaces: [] }],
  ['Linear', 'not installed', { workspaces: [space, { ...space, installed: false }] }],
  ['Discord', 'not linked', { ...discord, accounts: [] }],
  ['Discord', 'not joined', { ...discord, guilds: [{ ...guild, joined: false }] }]
])('%s %s is asked for on every look and focus', async (name, _state, value) => {
  const { method, useRead } = READS[name]!
  host.answer = () => (value ? { ok: true, value } : { ok: false, error: 'offline' })
  await visit(useRead)
  const view = renderHook(() => useRead())
  await flush()
  expect(asked(method)).toBe(2)
  host.answer = answerHealthy
  await focusWindow()
  await focusWindow()
  expect(asked(method)).toBe(3)
  view.unmount()
})

it('an answer without a workspace or server a bot is connected to is never kept', async () => {
  const connected = {
    ...BOT,
    slackApps: [{ teamId: 'T1' }, { teamId: 'T2' }],
    linearWorkspaces: [{ workspaceId: 'w2' }],
    discordServers: [{ guildId: 'g2' }]
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only where the bot is connected is read.
  publishBots([connected as unknown as Bot])
  for (const { useRead } of [READS.Slack!, READS.Linear!, READS.Discord!]) {
    await visit(useRead)
    await visit(useRead)
  }
  publishBots([])
  expect(host.calls).toHaveLength(6)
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

it('nothing is kept while a setup is open, nor what was read during it', async () => {
  await visit(useGitHub)
  // As a dialog mounts: its own effect after its content's.
  const setup = renderHook(() => {
    useGitHub()
    useConnectorSetupOpen(true)
  })
  await flush()
  expect(asked(GITHUB)).toBe(2)
  await visit(useGitHub)
  expect(asked(GITHUB)).toBe(3)
  setup.unmount()
  await visit(useGitHub)
  await visit(useGitHub)
  expect(asked(GITHUB)).toBe(4)
})

it('an answer asked for before a setup opened is not kept once it closes', async () => {
  let land = (): void => {}
  host.answer = (call) => new Promise((resolve) => (land = () => resolve(answerHealthy(call))))
  const read = refreshBotGitHub(LOCAL)
  const setup = renderHook(() => useConnectorSetupOpen(true))
  land()
  await act(async () => void (await read))
  setup.unmount()
  host.answer = answerHealthy
  await visit(useGitHub)
  expect(asked(GITHUB)).toBe(2)
})

it('nothing is kept while a change at the provider is waited for', async () => {
  await visit(useGitHub)
  const waiting = awaitGitHubChange(LOCAL)
  await visit(useGitHub)
  expect(asked(GITHUB)).toBe(2)
  stopAwaitingGitHub(LOCAL, waiting)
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

it('webhooks on screen follow a waiting call every 30 seconds, and a change here at once', async () => {
  const { method, useRead } = READS.webhooks!
  const view = renderHook(() => useRead())
  await flush()
  host.answer = () => ({ hooks: [{ ...hook, pendingCalls: 1 }] })
  await pass(MINUTE)
  expect(asked(method)).toBe(1)
  notifyWebhooksChanged(webhookBot)
  await flush()
  expect(asked(method)).toBe(2)
  await pass(MINUTE)
  expect(asked(method)).toBe(4)
  view.unmount()
})
