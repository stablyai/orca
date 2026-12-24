// @vitest-environment happy-dom
// Connect Slack through its real hook where an admin has to approve; bodies are the connector's own.
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { publishBots, stampBotHost } from '@/lib/bot-catalog-snapshot'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import type { Bot } from '../../../../../shared/bot-types'
import type { SlackAdminPress } from '../../../../../shared/bots/slack-orca-setup'
import { useBotSlackSetup } from './use-bot-slack-setup'

vi.mock('@/runtime/rpc/calls/runtime-rpc-call', () => ({ callRuntimeRpc: vi.fn() }))

const link = { authorizeUrl: 'https://slack.com/oauth/v2/authorize?state=s', expiresAt: 4e12 }
const app = { appId: 'A1', ...link }
const answered = (value: object) => ({ ok: true, value })
const admin = (adminApproval: string) => answered({ ...app, adminApproval })
const created = (step: string) => ({
  state: 'created',
  teamId: 'T1',
  appId: 'A1',
  viaOrca: [{ teamId: 'T1', teamName: 'Acme', step }]
})

const installed = {
  state: 'installed',
  teamId: 'T1',
  appId: 'A1',
  botUserId: 'UB',
  installerUserId: 'U1'
}

let root: ReturnType<typeof createRoot>
let setup: ReturnType<typeof useBotSlackSetup>
let state: object
let answer: object
let sent: Record<string, unknown>[]

const pass = (ms: number) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)))
const press = (press?: SlackAdminPress) =>
  act(async () => void (await setup.setUp('T1', undefined, press)))

async function open(id: string): Promise<void> {
  const bot = stampBotHost('runtime:box', {
    id,
    name: 'Scout',
    hostId: 'local',
    folder: 'scout',
    folderWorkspaceId: 'fw',
    agent: 'claude',
    avatar: null,
    paused: false,
    notifications: { needsPermission: true, taskComplete: true, couldNotFinish: true },
    members: [],
    slack: null,
    linear: null,
    github: null,
    chatSessionId: null,
    createdAt: 1,
    updatedAt: 1
  } satisfies Bot)
  publishBots([bot])
  function Harness() {
    setup = useBotSlackSetup(bot, 'T1')
    return null
  }
  root = createRoot(document.createElement('div'))
  await act(async () => root.render(<Harness />))
  await pass(0)
}

/** The setup of a bot whose admin was just asked. */
async function ask(id: string): Promise<void> {
  await open(id)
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
  state = created('ready')
  sent = []
  vi.mocked(callRuntimeRpc).mockImplementation(async (_target, method, params) => {
    if (method === 'bots.slack.state') {
      return answered(state)
    }
    if (method.startsWith('bots.slack.setUpApp')) {
      sent.push({ method, ...Object(params) })
      return answer
    }
    throw new Error(method)
  })
})

afterEach(() => {
  act(() => root.unmount())
  publishBots([])
  vi.useRealTimers()
  vi.resetAllMocks()
})

it('asks nothing without a press: an hour, a hidden window, or a return', async () => {
  await ask('idle')
  const visible = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden')
  await pass(60 * 60_000)
  visible.mockReturnValue('visible')
  await act(async () => {
    document.dispatchEvent(new Event('visibilitychange'))
    window.dispatchEvent(new Event('focus'))
  })
  await pass(60 * 60_000)
  expect(sent).toEqual([])
  expect(setup.step).toMatchObject({ kind: 'admin', approval: 'requested' })
})

it('shows each answer to Check again, which never asks the admin', async () => {
  const cases: [object, object][] = [
    [admin('requested'), { kind: 'admin', approval: 'requested', checked: true }],
    [admin('denied'), { kind: 'admin', approval: 'denied' }],
    [admin('needed'), { kind: 'admin', approval: 'needed' }],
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
    ],
    [
      { ok: false, error: 'slack_unavailable' },
      { kind: 'failed', code: 'slack_unavailable' }
    ]
  ]
  for (const [reply, step] of cases) {
    await ask('answers')
    answer = reply
    await press('check')
    expect(setup.step).toMatchObject(step)
    expect(sent.map((call) => call.adminRequest)).toEqual(['offer'])
    act(() => root.unmount())
  }
  await open('answers')
})

it('goes on through adding, as after any other press', async () => {
  await ask('adding')
  answer = answered({ state: 'adding' })
  await act(async () => void setup.setUp('T1'))
  await pass(0)
  expect(setup.step.kind).toBe('adding')
  answer = answered({ state: 'installed' })
  await pass(3_000)
  expect(setup.step.kind).toBe('installed')
})

it('shows the bot as installed, not a late error, when another device finished it', async () => {
  await ask('elsewhere')
  const late = Promise.withResolvers<object>()
  answer = late.promise
  await act(async () => void setup.setUp('T1'))
  state = { ...installed }
  await pass(3_100)
  late.resolve({ ok: false, error: 'wrong_workspace' })
  await pass(0)
  expect(setup.step).toMatchObject({ kind: 'installed', teamId: 'T1' })
})

it('shows the bot as installed once another device finished it, with nothing pressed here', async () => {
  await ask('seen')
  state = { ...installed }
  await pass(3_100)
  expect(setup.step).toMatchObject({ kind: 'installed', teamId: 'T1' })
  expect(sent).toEqual([])
})

it('sends nothing when a setup is opened again, also after a failed hand-off', async () => {
  await ask('again')
  act(() => root.unmount())
  await open('again')
  expect(setup.step).toMatchObject({ kind: 'prepare', teamId: 'T1' })
  await act(async () => void (await setup.retry('T1', true)))
  expect(setup.step).toMatchObject({ kind: 'prepare', teamId: 'T1', handOff: true })
  expect(sent).toEqual([])
})

it('goes from Orca’s first approval straight to asking the admin', async () => {
  state = { state: 'not_created', viaOrca: [{ teamId: 'T1', teamName: 'Acme', step: 'waiting' }] }
  await open('first')
  expect(setup.step.kind).toBe('orca')
  state = created('ready')
  answer = admin('needed')
  await pass(3_100)
  expect(setup.step).toMatchObject({ kind: 'admin', approval: 'needed' })
  expect(sent.map((call) => call.adminRequest)).toEqual(['offer'])
})

it('keeps Slack’s new link when Orca’s approval is gone, though the bot has an app', async () => {
  await ask('gone')
  answer = answered({ state: 'allow', ...link })
  state = created('waiting')
  await press()
  await pass(20_000)
  expect(setup.step).toMatchObject({ kind: 'orca', link })
  expect(sent).toHaveLength(1)
})
