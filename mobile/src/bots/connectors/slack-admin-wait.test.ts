// Connect Slack through the phone's real hook while an admin decides; bodies are the connector's own.
import { createElement } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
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
const admin = (adminApproval: string) => answered({ ...app, adminApproval, accountId: 'owner' })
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
const client = {
  sendRequest: async (method: string, params: object) => {
    sent.push({ method, ...params })
    return { id: 'x', ok: true, result: answer, _meta: { runtimeId: 'r' } }
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the setup only sends requests.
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
async function ask(): Promise<void> {
  await open()
  answer = admin('needed')
  await act(async () => setup.setUp('T1'))
  answer = admin('requested')
  await act(async () => {
    if (setup.step.kind === 'admin') {
      setup.askAdmin(setup.step)
    }
  })
  await pass(0)
  expect(setup.step).toMatchObject({ kind: 'admin', approval: 'requested' })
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

it('goes on by itself once the admin approved, with the app left open', async () => {
  await ask()
  await pass(30_000)
  answer = answered({ state: 'installed' })
  await pass(30_000)
  expect(setup.step.kind).toBe('installed')
  expect(sent).toHaveLength(2)
  expect(sent[1]).toMatchObject({ adminRequest: 'offer', expectedAccountId: 'owner' })
})

it('checks after active, inactive, active, and not in the background', async () => {
  await ask()
  await pass(10_000)
  await go('inactive')
  await go('active')
  await pass(0)
  expect(sent).toHaveLength(1)
  await go('background')
  await pass(300_000)
  expect(sent).toHaveLength(1)
})

it('keeps waiting while the computer is away, and leaves the wait for a lasting problem', async () => {
  await ask()
  answer = { ok: false, error: 'cloud_unreachable' }
  await pass(30_000)
  expect(setup.step).toMatchObject({ kind: 'admin', approval: 'requested' })
  for (const error of ['unknown_bot', 'account_changed', 'signed_out']) {
    act(() => renderer.unmount())
    await ask()
    answer = { ok: false, error }
    await pass(30_000)
    expect(setup.step).toMatchObject({ kind: 'failed', code: error })
    await pass(300_000)
    expect(sent).toHaveLength(1)
  }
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
