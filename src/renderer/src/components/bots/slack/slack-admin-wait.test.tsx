// @vitest-environment happy-dom
// Connect Slack through its real hook while an admin decides; bodies are the connector's own.
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { publishBots, stampBotHost } from '@/lib/bot-catalog-snapshot'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import type { Bot } from '../../../../../shared/bot-types'
import { useBotSlackSetup } from './use-bot-slack-setup'

vi.mock('@/runtime/rpc/calls/runtime-rpc-call', () => ({ callRuntimeRpc: vi.fn() }))

const link = { authorizeUrl: 'https://slack.com/oauth/v2/authorize?state=s', expiresAt: 4e12 }
const app = { appId: 'A1', ...link }
const answered = (value: object) => ({ ok: true, value })
const admin = (adminApproval: string) => answered({ ...app, adminApproval, accountId: 'owner' })
const created = (step: string) => ({
  state: 'created',
  teamId: 'T1',
  appId: 'A1',
  viaOrca: [{ teamId: 'T1', teamName: 'Acme', step }]
})

let root: ReturnType<typeof createRoot>
let setup: ReturnType<typeof useBotSlackSetup>
let state: object
let answer: object
let sent: Record<string, unknown>[]

const pass = (ms: number) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)))
const comeBack = () => act(async () => void window.dispatchEvent(new Event('focus')))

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
  answer = admin('needed')
  await act(async () => void (await setup.setUp('T1')))
  answer = admin('requested')
  await act(async () => {
    const { step } = setup
    await (step.kind === 'admin' ? setup.askAdmin(step) : null)
  })
  expect(setup.step).toMatchObject({ kind: 'admin', approval: 'requested' })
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

it('goes on by itself once the admin approved, with nobody leaving Orca', async () => {
  await ask('stays')
  await pass(30_000)
  expect(setup.step).toMatchObject({ kind: 'admin', approval: 'requested' })
  answer = answered({ state: 'installed' })
  await pass(30_000)
  expect(setup.step.kind).toBe('installed')
  expect(sent.map((call) => call.adminRequest)).toEqual(['offer', 'offer'])
  await pass(600_000)
  expect(sent).toHaveLength(2)
})

it('sees an approval between two quick returns, and checks less often after ten minutes', async () => {
  await ask('returns')
  await pass(20_000)
  await comeBack()
  await pass(0)
  await pass(1_000)
  await comeBack()
  await comeBack()
  await pass(4_000)
  expect(sent).toHaveLength(2)
  await pass(600_000)
  const early = sent.length
  expect(early).toBeGreaterThan(20)
  await pass(600_000)
  expect(sent.length - early).toBeLessThanOrEqual(6)
})

it('stops with the dialog, and while the window is hidden', async () => {
  await ask('hidden')
  const visible = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden')
  await pass(120_000)
  expect(sent).toEqual([])
  visible.mockReturnValue('visible')
  await comeBack()
  await pass(0)
  expect(sent).toHaveLength(1)
  act(() => root.unmount())
  await pass(600_000)
  expect(sent).toHaveLength(1)
  root = createRoot(document.createElement('div'))
})

it('keeps waiting through a passing problem, and leaves the wait for a lasting one', async () => {
  await ask('problems')
  for (const error of ['cloud_unreachable', 'cloud_error', 'slack_unavailable', 'rate_limited']) {
    answer = { ok: false, error }
    await pass(30_000)
    expect(setup.step).toMatchObject({ kind: 'admin', approval: 'requested' })
  }
  expect(sent).toHaveLength(4)
  for (const error of ['unknown_bot', 'signed_out', 'account_changed', 'wrong_workspace']) {
    act(() => root.unmount())
    await ask(error)
    answer = { ok: false, error }
    await pass(30_000)
    expect(setup.step).toMatchObject({ kind: 'failed', code: error })
    await pass(600_000)
    expect(sent).toHaveLength(1)
  }
})

it('sends each check for the account that asked', async () => {
  await ask('account')
  await pass(30_000)
  expect(sent[0]).toMatchObject({ method: 'bots.slack.setUpApp', expectedAccountId: 'owner' })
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
  await pass(30_000)
  await pass(20_000)
  expect(setup.step).toMatchObject({ kind: 'orca', link })
  expect(sent).toHaveLength(1)
})
