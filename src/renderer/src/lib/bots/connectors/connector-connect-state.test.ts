// @vitest-environment happy-dom
import { createElement } from 'react'
import { act, cleanup, fireEvent, render, renderHook, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { OauthLoopbackOpenArgs, OauthLoopbackWaitResult } from '#shared/oauth-loopback-ipc'
import { CONNECTOR_SIGN_IN_ON_PHONE_RUNTIME_CAPABILITY } from '#shared/bot-runtime-capabilities'
import { replaceRuntimeEnvironmentRevisions } from '@/runtime/rpc/environment-revisions/runtime-environment-revision'
import { createCompatibleRuntimeStatusResponse } from '@/runtime/rpc/testing/runtime-compatibility-test-fixture'
import {
  cancelConnectorConnect,
  redeemConnectorLink,
  redeemTeamsLink,
  startConnectorConnect,
  startTeamsSetup,
  useConnectorConnect
} from './connector-connect-state'
import { useRunPendingGitHubAccess } from './bot-github-pending-access'
import { refreshBotGitHub, useBotGitHubRead } from '@/lib/bots/connectors/bot-github-state'
import {
  addGitHubAccount,
  closeGitHubInstall,
  minimizeGitHubInstall
} from './bot-github-install-record'
import type { Bot } from '#shared/bot-types'
import { useConnectorSetup } from '@/components/bots/connectors/ConnectorSetupDialogs'
import { GitHubAccountSettings } from '@/components/bots/github/GitHubAccountSettings'
import { makeBot } from '@/components/automations/automations-page-fixtures'

const { rpc, readStatus, openHostPage, openPairedPage } = vi.hoisted(() => ({
  rpc: vi.fn(),
  readStatus: vi.fn(),
  openHostPage: vi.fn(() => 'orca-browser'),
  openPairedPage: vi.fn((_host, _url, options) => {
    options.onBrowserOpenComplete({ pageId: 'page' })
    return 'orca-browser'
  })
}))
vi.mock('@/runtime/rpc/calls/runtime-rpc-call', () => ({ callRuntimeRpc: rpc }))
vi.mock('@/runtime/rpc/compatibility/runtime-compatibility-probe', () => ({
  getRuntimeEnvironmentStatus: readStatus
}))
vi.mock('@/lib/bots/hosts/bot-host-page', () => ({
  botHostHasPageBot: () => true,
  useBotHostPagesOpen: () => true,
  openBotHostPage: openHostPage,
  openBotHostPageOrSay: openPairedPage
}))

const bot = { id: 'bot', hostId: 'runtime:server' } as const
const target = { kind: 'environment', environmentId: 'server' }
const pairing = { id: 'server', createdAt: 1, pairingRevision: 4 }
const url = 'https://example.test/authorize'
const link = { source: 'github' }
const openUrl = vi.fn<() => Promise<void>>()

function capabilities(names: string[]): void {
  readStatus.mockResolvedValue({
    ...createCompatibleRuntimeStatusResponse('server').result,
    capabilities: names
  })
}

beforeEach(() => {
  vi.clearAllMocks()
  vi.useFakeTimers()
  localStorage.clear()
  sessionStorage.clear()
  replaceRuntimeEnvironmentRevisions([pairing])
  vi.stubGlobal('api', { shell: { openUrl } })
  openUrl.mockResolvedValue(undefined)
  capabilities([CONNECTOR_SIGN_IN_ON_PHONE_RUNTIME_CAPABILITY])
  rpc.mockImplementation(async (_target, method) => {
    switch (method) {
      case 'bots.connect.start':
        return { ok: true, value: { tripId: 'trip', authorizeUrl: url } }
      case 'bots.connect.wait':
        return { state: 'done', result: { ok: true, value: null } }
      case 'bots.connect.redeem':
        return { ok: true, value: link }
      default:
        return { ok: false, error: 'fixture' }
    }
  })
})

afterEach(() => {
  cleanup()
  localStorage.clear()
  sessionStorage.clear()
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

it.each(['current', 're-paired', 'expired', 'removed'] as const)(
  'recovers only a current paired return after reloading (%s)',
  async (status) => {
    await startConnectorConnect(bot.hostId, 'github', { bot, destination: 'regular' })
    if (status === 'expired') {
      vi.setSystemTime(Date.now() + 10 * 60_000)
    }
    vi.resetModules()
    const fresh = await import('./connector-connect-state')
    if (status === 're-paired') {
      const registry =
        await import('@/runtime/rpc/environment-revisions/runtime-environment-revision')
      registry.replaceRuntimeEnvironmentRevisions([{ ...pairing, pairingRevision: 5 }])
    }
    if (status === 'removed') {
      const catalog =
        await import('@/runtime/rpc/environment-revisions/runtime-environment-pairing-refresh')
      catalog.setRuntimeEnvironmentCatalogRefresher(async () => new Map())
    }
    rpc.mockClear()

    const result = await fresh.redeemConnectorLink('github', 'result')

    if (status === 'current') {
      expect(result).toEqual({ ok: true, value: link })
      expect(rpc).toHaveBeenCalledWith(
        target,
        'bots.connect.redeem',
        {
          source: 'github',
          result: 'result'
        },
        { timeoutMs: undefined, expectedEnvironmentPairingRevision: 4 }
      )
    } else {
      expect(result).toEqual({ ok: false, error: 'expired' })
      expect(await fresh.redeemConnectorLink('github', 'result')).toEqual({
        ok: false,
        error: 'expired'
      })
      expect(rpc).not.toHaveBeenCalled()
    }
    expect(localStorage.length).toBe(0)
  }
)

it('keeps a canceled paired return away from the local fallback across renderer reload', async () => {
  await startConnectorConnect('local', 'github')
  await startConnectorConnect(bot.hostId, 'github', { bot, destination: 'regular' })
  cancelConnectorConnect(bot.hostId, 'github')
  expect(localStorage.length).toBe(0)
  vi.resetModules()
  const fresh = await import('./connector-connect-state')
  rpc.mockClear()

  expect(await fresh.redeemConnectorLink('github', 'result')).toEqual({
    ok: false,
    error: 'expired'
  })
  expect(rpc).not.toHaveBeenCalled()

  await fresh.startConnectorConnect('local', 'github')
  expect(await fresh.redeemConnectorLink('github', 'new-result')).toEqual({ ok: true, value: link })
})

it('keeps a successful redemption in control when another callback arrives after expiry', async () => {
  const { result } = renderHook(() => useConnectorConnect(bot.hostId, 'github'))
  await act(() => startConnectorConnect(bot.hostId, 'github', { bot, destination: 'regular' }))
  const called = Promise.withResolvers<void>()
  const response = Promise.withResolvers<{ ok: true; value: typeof link }>()
  rpc.mockImplementationOnce(() => {
    called.resolve()
    return response.promise
  })

  await act(async () => {
    const first = redeemConnectorLink('github', 'result')
    await called.promise
    vi.setSystemTime(Date.now() + 10 * 60_000)
    const late = redeemConnectorLink('github', 'result')
    await Promise.resolve()
    response.resolve({ ok: true, value: link })
    await Promise.all([first, late])
  })

  expect(result.current).toEqual({ status: 'linked', link })
  expect(rpc.mock.calls.filter(([, method]) => method === 'bots.connect.redeem')).toHaveLength(1)
})

it.each(['local', bot.hostId] as const)(
  'redeems a valid callback behind two stale tokens (%s)',
  async (hostId) => {
    await startConnectorConnect(
      hostId,
      'github',
      hostId === 'local' ? {} : { bot, destination: 'regular' }
    )
    const called = Promise.withResolvers<void>()
    const response = Promise.withResolvers<{ ok: false; error: string }>()
    rpc
      .mockImplementationOnce(() => {
        called.resolve()
        return response.promise
      })
      .mockResolvedValueOnce({ ok: false, error: 'expired' })

    const stale = redeemConnectorLink('github', 'stale')
    await called.promise
    const second = redeemConnectorLink('github', 'also-stale')
    const valid = redeemConnectorLink('github', 'valid')
    await Promise.resolve()
    response.resolve({ ok: false, error: 'expired' })

    expect(await stale).toEqual({ ok: false, error: 'expired' })
    expect(await second).toEqual({ ok: false, error: 'expired' })
    expect(await valid).toEqual({ ok: true, value: link })
    expect(
      rpc.mock.calls
        .filter(([, method]) => method === 'bots.connect.redeem')
        .map(([, , params]) => params.result)
    ).toEqual(['stale', 'also-stale', 'valid'])
  }
)

function stubLoopback() {
  const waited = Promise.withResolvers<OauthLoopbackWaitResult>()
  const oauthLoopback = {
    open: vi.fn<
      (args: OauthLoopbackOpenArgs) => Promise<{ listenerId: string; port: number } | null>
    >(async () => ({ listenerId: 'L-1', port: 45_123 })),
    arm: vi.fn(async () => true),
    wait: vi.fn(() => waited.promise),
    finish: vi.fn(async () => {}),
    cancel: vi.fn(async () => {})
  }
  vi.stubGlobal('api', { shell: { openUrl }, oauthLoopback })
  return { oauthLoopback, waited }
}

it('rejects a local loopback return after the paired host re-pairs and cancels listeners on cancel', async () => {
  const { oauthLoopback, waited } = stubLoopback()
  const tripId = '22222222-2222-4222-8222-222222222222'
  const code = 'd'.repeat(43)
  rpc.mockImplementation(async (_target, method) => {
    switch (method) {
      case 'bots.connect.start':
        return { ok: true, value: { tripId, authorizeUrl: url, clientLoopback: true } }
      case 'bots.connect.wait':
        return { state: 'done', result: { ok: true, value: null } }
      default:
        return { ok: true, value: link }
    }
  })

  const { result } = renderHook(() => useConnectorConnect(bot.hostId, 'linear'))
  await act(() => startConnectorConnect(bot.hostId, 'linear', { bot, destination: 'regular' }))
  replaceRuntimeEnvironmentRevisions([{ ...pairing, pairingRevision: 5 }])
  rpc.mockClear()

  await act(async () => {
    waited.resolve({
      status: 'received',
      callbackUrl: `http://127.0.0.1:45123/connector/done?r=${code}&n=${'n'.repeat(43)}`,
      query: `r=${code}&n=${'n'.repeat(43)}`
    })
    await Promise.resolve()
  })

  await vi.waitFor(() => {
    expect(result.current).toEqual({ status: 'failed', error: 'expired' })
  })
  expect(rpc).not.toHaveBeenCalled()
  expect(oauthLoopback.finish).toHaveBeenCalledWith({
    listenerId: 'L-1',
    outcome: { ok: false }
  })

  // Explicit cancel closes the active desktop listener.
  replaceRuntimeEnvironmentRevisions([pairing])
  const second = stubLoopback()
  await act(() => startConnectorConnect(bot.hostId, 'linear', { bot, destination: 'regular' }))
  act(() => cancelConnectorConnect(bot.hostId, 'linear'))
  expect(second.oauthLoopback.cancel).toHaveBeenCalledWith({ listenerId: 'L-1' })
})

it('does not forward a loopback callback to another window’s newer paired host', async () => {
  const { oauthLoopback, waited } = stubLoopback()
  const code = 'e'.repeat(43)
  rpc.mockImplementation(async (_target, method) => {
    switch (method) {
      case 'bots.connect.start':
        return { ok: true, value: { tripId: 'trip-1', authorizeUrl: url, clientLoopback: true } }
      case 'bots.connect.wait':
        return { state: 'done', result: { ok: true, value: null } }
      default:
        return { ok: true, value: link }
    }
  })

  const { result } = renderHook(() => useConnectorConnect(bot.hostId, 'linear'))
  await act(() => startConnectorConnect(bot.hostId, 'linear', { bot, destination: 'regular' }))

  // Another window starts Linear on a different paired host and replaces the shared return record.
  const otherWindowRecord = JSON.stringify({
    hostId: 'runtime:other-server',
    pairingRevision: 9,
    expiresAt: Date.now() + 10 * 60_000
  })
  localStorage.setItem('orca.bots.connectorReturn.v1.linear', otherWindowRecord)
  rpc.mockClear()

  await act(async () => {
    waited.resolve({
      status: 'received',
      callbackUrl: `http://127.0.0.1:45123/connector/done?r=${code}&n=${'n'.repeat(43)}`,
      query: `r=${code}&n=${'n'.repeat(43)}`
    })
    await Promise.resolve()
  })

  await vi.waitFor(() => {
    expect(result.current).toEqual({ status: 'failed', error: 'expired' })
  })
  expect(rpc).not.toHaveBeenCalled()
  expect(localStorage.getItem('orca.bots.connectorReturn.v1.linear')).toBe(otherWindowRecord)
  expect(oauthLoopback.finish).toHaveBeenCalledWith({
    listenerId: 'L-1',
    outcome: { ok: false }
  })
})

it.each([
  { host: 'current', destination: 'regular' },
  { host: 'current', destination: 'paired' },
  { host: 'older', destination: 'regular' },
  { host: 'older', destination: 'paired' }
] as const)(
  'opens Add org in the chosen browser ($host host, $destination)',
  async ({ host, destination }) => {
    const installUrl = 'https://example.test/install'
    const start = host === 'current' ? { addAccess: true } : {}
    if (host === 'older') {
      capabilities([])
    }
    rpc.mockImplementation(async (_target, method) => {
      switch (method) {
        case 'bots.github.state':
          return { ok: true, value: { installUrl, account: null, installations: [] } }
        case 'bots.connect.start':
          return { ok: true, value: { tripId: 'trip', authorizeUrl: url, ...start } }
        case 'bots.connect.wait':
          return { state: 'done', result: { ok: true, value: null } }
        default:
          return { ok: true, value: null }
      }
    })
    await refreshBotGitHub(bot.hostId)
    const connected = makeBot({ github: {} })
    Object.assign(connected, bot)
    const { result } = renderHook(() => useConnectorSetup(connected))

    act(() => result.current.start('github', { workspace: 'acme-labs', destination }))

    const page = host === 'current' ? url : installUrl
    if (destination === 'regular') {
      await vi.waitFor(() => expect(openUrl).toHaveBeenCalledWith(page))
      expect(openPairedPage).not.toHaveBeenCalled()
    } else {
      await vi.waitFor(() =>
        expect(openPairedPage).toHaveBeenCalledWith(bot.hostId, page, expect.anything())
      )
      expect(openUrl).not.toHaveBeenCalled()
    }
    expect(openHostPage).not.toHaveBeenCalled()
    act(() => closeGitHubInstall())
  }
)

it('adds a GitHub account in this computer’s browser, or on a server too old to return it here', async () => {
  const connected = { ...bot, name: 'Bot', github: {} }
  const startParams = () =>
    rpc.mock.calls.filter(([, method]) => method === 'bots.connect.start').map(([, , sent]) => sent)

  addGitHubAccount(connected)
  await vi.waitFor(() => expect(openUrl).toHaveBeenCalledExactlyOnceWith(url))
  expect(startParams()).toEqual([{ source: 'github', switchAccount: true, returnTo: 'client' }])
  expect(openHostPage).not.toHaveBeenCalled()
  expect(await redeemConnectorLink('github', 'result')).toEqual({ ok: true, value: link })
  closeGitHubInstall()

  rpc.mockClear()
  openUrl.mockClear()
  capabilities([])
  addGitHubAccount(connected)
  await vi.waitFor(() =>
    expect(openHostPage).toHaveBeenCalledExactlyOnceWith(bot.hostId, url, expect.anything())
  )
  expect(startParams()).toEqual([{ source: 'github', switchAccount: true }])
  expect(openUrl).not.toHaveBeenCalled()
  closeGitHubInstall()
})

it.each([
  'stays open',
  'retries',
  'closes',
  'minimizes',
  'loses its host for a while',
  'loses GitHub'
] as const)(
  'keeps an Add org browser choice made before GitHub is read (setup %s)',
  async (setup) => {
    const cold = { id: 'cold', hostId: `runtime:cold ${setup}` } as const
    replaceRuntimeEnvironmentRevisions([{ ...pairing, id: `cold ${setup}` }])
    const states = [Promise.withResolvers<unknown>(), Promise.withResolvers<unknown>()]
    const [first, second] = states
    rpc.mockImplementation(async (_target, method) => {
      switch (method) {
        case 'bots.github.state':
          return states.shift()?.promise
        case 'bots.connect.start':
          return { ok: true, value: { tripId: 'trip', authorizeUrl: url, addAccess: true } }
        case 'bots.connect.wait':
          return { state: 'done', result: { ok: true, value: null } }
        default:
          return { ok: true, value: null }
      }
    })
    const ready = {
      ok: true,
      value: {
        installUrl: 'https://example.test/install',
        account: { userId: '1', login: 'octocat' },
        installations: [{ installationId: '1', accountLogin: 'octocat' }]
      }
    }
    let reading = refreshBotGitHub(cold.hostId)
    const connected = makeBot({ github: {} })
    Object.assign(connected, cold)
    // As the setup surface follows it, with the bot as currently listed.
    const initialProps: { listed: Bot | undefined } = { listed: connected }
    const surface = renderHook(
      ({ listed }: typeof initialProps) =>
        useRunPendingGitHubAccess(listed, useBotGitHubRead(cold.hostId)),
      { initialProps, reactStrictMode: true }
    )
    const { result } = renderHook(() => useConnectorSetup(connected))
    act(() => result.current.start('github', { workspace: 'acme-labs', destination: 'paired' }))
    if (setup === 'closes') {
      act(() => closeGitHubInstall())
    }
    if (setup === 'minimizes') {
      act(() => minimizeGitHubInstall())
    }
    if (setup === 'loses its host for a while') {
      surface.rerender({ listed: undefined })
      surface.rerender({ listed: connected })
    }
    if (setup === 'loses GitHub') {
      surface.rerender({ listed: { ...connected, github: null } })
    }
    if (setup === 'retries') {
      first.resolve({ ok: false, error: 'fixture' })
      await act(() => reading)
      reading = refreshBotGitHub(cold.hostId)
      second.resolve(ready)
    }
    first.resolve(ready)
    await act(() => reading)
    await vi.advanceTimersByTimeAsync(100)

    const starts = rpc.mock.calls.filter(([, method]) => method === 'bots.connect.start')
    if (setup !== 'stays open' && setup !== 'retries') {
      expect(starts).toEqual([])
      expect(openPairedPage).not.toHaveBeenCalled()
    } else {
      expect(starts).toHaveLength(1)
      expect(starts[0]?.[2]).toMatchObject({ addAccess: { workspace: 'acme-labs' } })
      expect(openPairedPage).toHaveBeenCalledExactlyOnceWith(cold.hostId, url, expect.anything())
    }
    expect(openUrl).not.toHaveBeenCalled()
    act(() => closeGitHubInstall())
  }
)

it('keeps the linked GitHub user when Reconnect is cancelled, and lists another one beside them', async () => {
  const user = (userId: string, login: string) => ({
    userId,
    login,
    installations: ['1'],
    defaultBotId: null
  })
  const accounts = [user('1', 'octocat')]
  const signIn = Promise.withResolvers<unknown>()
  let waits = 0
  rpc.mockImplementation(async (_target, method, params) => {
    switch (method) {
      case 'bots.github.state':
        return {
          ok: true,
          value: {
            installUrl: 'https://example.test/install',
            account: accounts[0] ?? null,
            accounts: [...accounts],
            installations: [{ installationId: '1', accountLogin: 'acme-labs', repositories: null }],
            defaultBotId: null
          }
        }
      case 'bots.github.unlink':
        accounts.splice(
          accounts.findIndex((entry) => entry.userId === params.userId),
          1
        )
        return { ok: true }
      case 'bots.connect.start':
        return { ok: true, value: { tripId: 'trip', authorizeUrl: url } }
      case 'bots.connect.wait':
        waits += 1
        return waits === 1
          ? { state: 'done', result: { ok: false, error: 'cancelled' } }
          : signIn.promise
      default:
        return { ok: true, value: null }
    }
  })
  await act(() => refreshBotGitHub(bot.hostId))
  render(createElement(GitHubAccountSettings, { hostId: bot.hostId, hostName: 'Server' }))
  const reconnect = () =>
    act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Reconnect' }))
      await vi.advanceTimersByTimeAsync(100)
    })

  await reconnect()
  expect(waits).toBe(1)
  await act(() => refreshBotGitHub(bot.hostId))
  screen.getByText('Linked as octocat')

  await reconnect()
  expect(waits).toBe(2)
  accounts.push(user('2', 'hubot'))
  await act(async () => {
    signIn.resolve({ state: 'done', result: { ok: true, value: link } })
    await vi.advanceTimersByTimeAsync(100)
  })
  screen.getByText('Linked as octocat')
  screen.getByText('Linked as hubot')
  expect(screen.getAllByRole('button', { name: 'Unlink' })).toHaveLength(2)
})

it('opens only Microsoft’s own page for Teams, and no foreign link ends the sign-in', async () => {
  const setup = { companyId: 'acme', state: 'review', since: 1 }
  const teamsLink = { source: 'teams', teamsSetup: { botId: 'bot', company: setup } }
  let page = 'https://login.microsoftonline.com.evil.example/authorize'
  let answer: object = { ok: false, error: 'expired' }
  rpc.mockImplementation(async (_target, method) => {
    switch (method) {
      case 'bots.teams.setUp':
        return { ok: true, value: { tripId: 'trip', authorizeUrl: page, expiresAt: 1 } }
      case 'bots.connect.wait':
        return { state: 'done', result: { ok: true, value: null } }
      case 'bots.connect.redeem':
        return answer
      default:
        return { ok: false, error: 'teams_off' }
    }
  })
  const { result } = renderHook(() => useConnectorConnect('local', 'teams'))
  // Before any sign-in, a link prepared for somebody else leaves no error behind.
  const foreign = 'f'.repeat(43)
  expect(await redeemTeamsLink(foreign)).toBeNull()
  expect(result.current).toEqual({ status: 'idle' })

  const local = {
    bot: { id: 'bot', hostId: 'local' },
    destination: 'regular',
    owner: 'setup'
  } as const
  await act(() => startTeamsSetup('local', 'bot', local))
  expect(openUrl).not.toHaveBeenCalled()
  expect(result.current.status).toBe('failed')

  page = 'https://login.microsoftonline.com/organizations/oauth2/v2.0/authorize'
  await act(() => startTeamsSetup('local', 'bot', local))
  expect(openUrl).toHaveBeenCalledOnce()
  for (const error of ['expired', 'wrong_account', 'cloud_error']) {
    answer = { ok: false, error }
    await act(() => redeemTeamsLink(foreign))
    expect(result.current).toEqual({ status: 'waiting' })
  }
  rpc.mockClear()
  await act(() => redeemTeamsLink('malformed'))
  expect(rpc).not.toHaveBeenCalled()

  answer = { ok: true, value: teamsLink }
  await act(() => redeemTeamsLink('o'.repeat(43)))
  expect(result.current).toEqual({ status: 'linked', link: teamsLink })

  // "Link Orca account" in Teams says it is connected only after a sign-in of its own, and closing it ends no other.
  const itsMe = renderHook(() => useConnectorConnect('local', 'teams', 'its-me'))
  expect(itsMe.result.current).toEqual({ status: 'idle' })
  act(() => cancelConnectorConnect('local', 'teams', 'its-me'))
  expect(result.current.status).toBe('linked')
})

it('leaves another window’s paired sign-in alone when an idle window closes', async () => {
  await startConnectorConnect(bot.hostId, 'github', { bot, destination: 'regular' })
  const stored = JSON.stringify(localStorage)
  vi.resetModules()
  const idleWindow = await import('./connector-connect-state')
  rpc.mockClear()

  idleWindow.cancelConnectorConnect(bot.hostId, 'github')

  expect(JSON.stringify(localStorage)).toBe(stored)
  expect(rpc).not.toHaveBeenCalled()
})

it('cancels on the host only a sign-in it was asked to begin', async () => {
  const sent = (): unknown[] => rpc.mock.calls.map(([, method]) => method)
  const answers: ((status: unknown) => void)[] = []
  const pressWhileChecking = (): Promise<void> => {
    readStatus.mockImplementation(() => new Promise((resolve) => void answers.push(resolve)))
    return startConnectorConnect(bot.hostId, 'github', { bot, destination: 'regular' })
  }
  cancelConnectorConnect(bot.hostId, 'github')
  rpc.mockClear()
  const early = pressWhileChecking()
  cancelConnectorConnect(bot.hostId, 'github')
  expect(sent()).toEqual([])

  capabilities([CONNECTOR_SIGN_IN_ON_PHONE_RUNTIME_CAPABILITY])
  await startConnectorConnect(bot.hostId, 'github', { bot, destination: 'regular' })
  rpc.mockClear()
  // Pressed again: the first sign-in still runs on the host, so this cancel is for it.
  const again = pressWhileChecking()
  cancelConnectorConnect(bot.hostId, 'github')
  expect(sent()).toEqual(['bots.connect.cancel'])

  const ready = {
    ...createCompatibleRuntimeStatusResponse('server').result,
    capabilities: [CONNECTOR_SIGN_IN_ON_PHONE_RUNTIME_CAPABILITY]
  }
  answers.forEach((answer) => answer(ready))
  await Promise.all([early, again])
  expect(sent()).toEqual(['bots.connect.cancel'])
})

it('ends only its own sign-in, also after another computer’s took its place on the server', async () => {
  let running: string | undefined
  let begun = 0
  rpc.mockImplementation(async (_target, method, params) => {
    if (method === 'bots.connect.start') {
      running = `mine-${++begun}`
      return { ok: true, value: { tripId: running, authorizeUrl: url } }
    }
    if (method === 'bots.connect.cancel' && [undefined, running].includes(params.tripId)) {
      running = undefined
    }
    return { state: 'done', result: { ok: true, value: null } }
  })
  const signIn = () => startConnectorConnect(bot.hostId, 'github', { bot, destination: 'regular' })

  await signIn()
  cancelConnectorConnect(bot.hostId, 'github')
  expect(running).toBeUndefined()

  await signIn()
  running = 'theirs'
  cancelConnectorConnect(bot.hostId, 'github')
  expect(running).toBe('theirs')

  await signIn()
  running = 'theirs'
  // Pressed again, and cancelled while the server is asked whether it can.
  readStatus.mockImplementation(() => new Promise(() => {}))
  void signIn()
  cancelConnectorConnect(bot.hostId, 'github')
  expect(running).toBe('theirs')
})

it('ends a sign-in cancelled before the computer had begun it, and opens no page for it', async () => {
  const started = Promise.withResolvers<object>()
  const ended: unknown[] = []
  const asked: string[] = []
  rpc.mockImplementation(async (_target, method, params) => {
    asked.push(method)
    if (method === 'bots.connect.cancel') {
      ended.push(params.tripId)
    }
    if (method === 'bots.connect.wait') {
      return { state: 'done', result: { ok: false, error: 'expired' } }
    }
    return method === 'bots.connect.start' ? started.promise : {}
  })
  const start = startConnectorConnect('local', 'slack', {
    destination: 'regular',
    owner: 'a',
    slackLink: { slackPerson: { teamId: 'T1' }, expectedAccountId: 'maya' }
  })
  cancelConnectorConnect('local', 'slack', 'a')
  // Nothing of it to end there yet, and what runs there is another window's.
  expect(asked).toEqual(['bots.connect.start'])
  // Held to them, so only the cancelling keeps its page closed.
  started.resolve({ ok: true, value: { tripId: 'late', authorizeUrl: `${url}?team=T1` } })
  await start
  expect(renderHook(() => useConnectorConnect('local', 'slack')).result.current.status).toBe('idle')
  expect(asked).toEqual(['bots.connect.start', 'bots.connect.cancel'])
  // By its own id, so another window's newer sign-in goes on.
  expect(ended).toEqual(['late'])
  expect(openUrl).not.toHaveBeenCalled()
})

it('opens a Slack sign-in held to one person only where its address says so, and ends it by its id', async () => {
  const ended: unknown[] = []
  let authorizeUrl = url
  rpc.mockImplementation(async (_target, method, params) => {
    if (method === 'bots.connect.cancel') {
      ended.push(params.tripId)
    }
    if (method === 'bots.connect.wait') {
      return { state: 'done', result: { ok: false, error: 'expired' } }
    }
    return method === 'bots.connect.start'
      ? { ok: true, value: { tripId: 'mine', authorizeUrl } }
      : {}
  })
  const slackLink = { slackPerson: { teamId: 'T1' } }
  const start = (hostId: 'local' | 'runtime:server') =>
    startConnectorConnect(hostId, 'slack', { destination: 'regular', slackLink })
  // An older cloud, or an older Orca on a paired computer, would link whoever signs in.
  for (const hostId of ['local', bot.hostId] as const) {
    const { result } = renderHook(() => useConnectorConnect(hostId, 'slack'))
    await act(() => start(hostId))
    expect(result.current).toEqual({ status: 'failed', error: 'slack_sign_in_off' })
  }
  expect(ended).toEqual(['mine', 'mine'])
  expect(openUrl).not.toHaveBeenCalled()
  expect(openHostPage).not.toHaveBeenCalled()

  // The browser doesn't open: only this sign-in ends, not one another window began since.
  authorizeUrl = `${url}?team=T1`
  openUrl.mockRejectedValueOnce(new Error('no browser'))
  await act(() => start('local'))
  expect(openUrl).toHaveBeenCalledTimes(1)
  expect(ended).toEqual(['mine', 'mine', 'mine'])
})
