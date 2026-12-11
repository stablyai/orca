// @vitest-environment happy-dom

import { act, cleanup, renderHook, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/store', () => ({
  useAppStore: <T,>(selector: (state: unknown) => T): T =>
    selector({ orcaProfileAuthStatus: { cloud: { userId: 'user_1', activeOrgId: 'org_a' } } })
}))
const call = vi.hoisted(() => vi.fn())
const open = vi.hoisted(() => vi.fn())
const toastError = vi.hoisted(() => vi.fn())
vi.mock('./cloud-bots-call', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  cloudBotsCall: call
}))
vi.mock('@/lib/browser/navigation/app-http-link-open', () => ({ openAppHttpLink: open }))
vi.mock('sonner', () => ({ toast: { error: toastError, success: vi.fn() } }))

import { isSlackInstallUrl, useCloudBotSlack } from './use-cloud-bot-slack'

const BOT = 'cb_0123456789abcdef01234567'
const INSTALL = 'https://slack.com/oauth/v2/authorize?client_id=1'

type Answers = Record<string, unknown[]>
function answer(answers: Answers): void {
  call.mockImplementation(async (op: string) => {
    const next = answers[op]?.shift()
    return next ?? { ok: true, value: { apps: [] } }
  })
}

function render() {
  return renderHook(() => useCloudBotSlack({ botId: BOT, routes: [], reloadBot: vi.fn() }))
}

describe('Cloud Slack setup', () => {
  afterEach(() => {
    cleanup()
    call.mockReset()
    open.mockReset()
    toastError.mockReset()
  })

  it('sends the trimmed token to the cloud grant route, then makes the app and opens Slack', async () => {
    answer({
      createSlackGrant: [{ ok: true, value: { teamId: 'T1' } }],
      createSlackApp: [{ ok: true, value: { installUrl: INSTALL } }]
    })
    const { result } = render()
    await waitFor(() => expect(result.current.apps.state).toBe('ready'))
    act(() => result.current.openConnect())
    act(() => result.current.submitToken('  xoxe-1-abc\n'))
    await waitFor(() => expect(open).toHaveBeenCalledWith(INSTALL, { destination: 'system' }))
    const grant = call.mock.calls.find(([op]) => op === 'createSlackGrant')
    expect(grant?.[1].body.refreshToken).toBe('xoxe-1-abc')
    const app = call.mock.calls.find(([op]) => op === 'createSlackApp')
    expect(app?.[1]).toMatchObject({ botId: BOT, body: { teamId: 'T1' } })
    expect(result.current.connect.open).toBe(false)
  })

  it('shows Slack’s refusal of the token in the dialog', async () => {
    answer({
      createSlackGrant: [
        { ok: false, error: { code: 'invalid_request', reason: 'grant_expired', status: 400 } }
      ]
    })
    const { result } = render()
    act(() => result.current.openConnect())
    act(() => result.current.submitToken('xoxe-1-old'))
    await waitFor(() =>
      expect(result.current.connect.error).toBe(
        'Slack refused that token. Generate a new one and paste it.'
      )
    )
    expect(result.current.connect.busy).toBe(false)
    expect(call.mock.calls.some(([op]) => op === 'createSlackApp')).toBe(false)
  })

  it('sends the user back to paste a token when app creation finds no cloud grant', async () => {
    answer({
      createSlackApp: [
        { ok: false, error: { code: 'forbidden', reason: 'grant_expired', status: 403 } }
      ]
    })
    const { result } = render()
    act(() => result.current.install('T1'))
    await waitFor(() => expect(result.current.connect.open).toBe(true))
    expect(result.current.connect.reconnectTeamId).toBe('T1')
    expect(toastError).not.toHaveBeenCalled()
    expect(open).not.toHaveBeenCalled()
  })

  it('hides itself on a connector without the Slack setup routes', async () => {
    answer({ listSlackApps: [{ ok: false, error: { code: 'not_found', status: 404 } }] })
    const { result } = render()
    await waitFor(() => expect(result.current.unavailable).toBe(true))
  })
})

it('opens only Slack install links', () => {
  expect(isSlackInstallUrl(INSTALL)).toBe(true)
  expect(isSlackInstallUrl('https://acme.slack.com/x')).toBe(true)
  expect(isSlackInstallUrl('http://slack.com/x')).toBe(false)
  expect(isSlackInstallUrl('https://slack.com.evil.test/x')).toBe(false)
  expect(isSlackInstallUrl('not a url')).toBe(false)
})
