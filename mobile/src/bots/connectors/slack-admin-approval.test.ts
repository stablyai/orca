// Connect Slack through the phone's real hook where an admin has to approve; bodies are the connector's own.
import { createElement } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { SlackAdminPress } from '../../../../src/shared/bots/slack-orca-setup'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import type { PhoneSlackView } from './use-phone-bot-slack'
import { usePhoneSlackSetup } from './use-phone-slack-setup'

const phone = vi.hoisted(() => {
  const listeners = new Set<(state: string) => void>()
  const AppState = {
    currentState: 'active',
    addEventListener: (_event: string, listener: (state: string) => void) => {
      listeners.add(listener)
      return { remove: () => listeners.delete(listener) }
    }
  }
  const opened: string[] = []
  return { AppState, listeners, opened }
})
vi.mock('react-native', () => ({ AppState: phone.AppState }))
vi.mock('../../platform/external-links/external-link', () => ({
  openExternalLink: async (url: string) => phone.opened.push(url) > 0
}))

const link = { authorizeUrl: 'https://slack.com/oauth/v2/authorize?state=s', expiresAt: 4e12 }
const app = { appId: 'A1', ...link }
const answered = (value: object) => ({ ok: true, value })
const admin = (adminApproval: string) => answered({ ...app, adminApproval })
const created = (step: 'ready' | 'waiting'): PhoneSlackView => ({
  status: 'ready',
  slack: { state: 'created', teamId: 'T1', appId: 'A1', viaOrca: [{ teamId: 'T1', step }] }
})
const none: string[] = []
const t = (_key: string, words: string) => words

let setup: ReturnType<typeof usePhoneSlackSetup>
let renderer: ReactTestRenderer
let view: PhoneSlackView
let answer: object
let sent: Record<string, unknown>[]
// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the setup only sends requests.
const client = {
  sendRequest: async (method: string, params: object) => {
    sent.push({ method, ...params })
    return { id: 'x', ok: true, result: answer, _meta: { runtimeId: 'r' } }
  }
} as unknown as RpcClient
const slack = {
  get view() {
    return view
  },
  refresh: async () => view
}

const pass = (ms: number) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)))
const go = (state: string) =>
  act(async () => {
    phone.AppState.currentState = state
    phone.listeners.forEach((listener) => listener(state))
  })

function Harness() {
  setup = usePhoneSlackSetup({
    client,
    botId: 'scout',
    teamId: 'T1',
    inSlack: false,
    knownTeams: none,
    slack,
    hostName: 'Work Mac',
    t
  })
  return null
}

async function open(): Promise<void> {
  await act(async () => void (renderer = create(createElement(Harness))))
  await pass(0)
}
const press = async (press?: SlackAdminPress) => {
  await act(async () => setup.setUp('T1', press))
  await pass(0)
}
async function ask(): Promise<void> {
  await open()
  sent.length = 0
  answer = admin('needed')
  await press()
  expect(setup.step).toMatchObject({ kind: 'admin', approval: 'needed' })
  answer = admin('requested')
  await press('ask')
  expect(setup.step).toEqual({ kind: 'admin', teamId: 'T1', approval: 'requested' })
  expect(sent.map((call) => call.adminRequest)).toEqual(['offer', 'send'])
  sent.length = 0
}

beforeEach(() => {
  Reflect.set(globalThis, 'IS_REACT_ACT_ENVIRONMENT', true)
  vi.useFakeTimers()
  phone.AppState.currentState = 'active'
  phone.opened.length = 0
  view = created('ready')
  sent = []
})
afterEach(() => {
  act(() => renderer.unmount())
  expect(phone.listeners.size).toBe(0)
  vi.useRealTimers()
})

it('asks nothing without a press: an hour, or a return to the app', async () => {
  await ask()
  for (const state of ['inactive', 'active', 'background', 'active']) {
    await go(state)
    await pass(60 * 60_000)
  }
  expect(sent).toEqual([])
  expect(setup.step).toMatchObject({ kind: 'admin', approval: 'requested' })
})

it('shows each answer to Check again, which never asks the admin', async () => {
  const cases: [object, object][] = [
    [admin('requested'), { kind: 'admin', approval: 'requested', checked: true }],
    [admin('denied'), { kind: 'admin', approval: 'denied' }],
    [answered({ state: 'installed' }), { kind: 'installed' }],
    [
      { ok: false, error: 'signed_out' },
      { kind: 'failed', code: 'signed_out' }
    ],
    [
      { ok: false, error: 'unknown_bot' },
      { kind: 'failed', code: 'unknown_bot' }
    ],
    [
      { ok: false, error: 'account_changed' },
      { kind: 'failed', code: 'account_changed' }
    ]
  ]
  for (const [reply, step] of cases) {
    await ask()
    answer = reply
    await press('check')
    expect(setup.step).toMatchObject(step)
    expect(sent.map((call) => call.adminRequest)).toEqual(['offer'])
    act(() => renderer.unmount())
  }
  await open()
})

it('shows the bot as installed, not a late error, when another device finished it', async () => {
  await ask()
  view = {
    status: 'ready',
    slack: { state: 'installed', teamId: 'T1', appId: 'A1', botUserId: 'UB', installerUserId: 'U1' }
  }
  answer = { ok: false, error: 'wrong_workspace' }
  await press()
  expect(setup.step).toMatchObject({ kind: 'installed', teamId: 'T1' })
})

it('opens Slack’s new link when Orca’s approval is gone, instead of asking to continue again', async () => {
  await open()
  expect(setup.step.kind).toBe('prepare')
  view = created('waiting')
  answer = answered({ state: 'allow', ...link })
  await act(async () => setup.setUp('T1'))
  await pass(10_000)
  expect(setup.step).toMatchObject({ kind: 'orca', link })
  await act(async () => setup.continueInSlack())
  await pass(10_000)
  expect(phone.opened).toEqual([link.authorizeUrl])
  expect(setup.step).toMatchObject({ kind: 'orca', link: null })
  expect(sent).toHaveLength(1)
})

it('sends nothing when the setup is opened again', async () => {
  await ask()
  act(() => renderer.unmount())
  await open()
  expect(setup.step).toMatchObject({ kind: 'prepare', teamId: 'T1' })
  expect(sent).toEqual([])
})
