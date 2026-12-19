// @vitest-environment happy-dom
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { CONNECTOR_CONNECT_CODE_PATTERN } from '../../../shared/connectors/connector-return-link-url'
import type {
  OauthLoopbackOpenArgs,
  OauthLoopbackWaitResult
} from '../../../shared/oauth-loopback-ipc'
import { CONNECTOR_SIGN_IN_ON_PHONE_RUNTIME_CAPABILITY } from '../../../shared/bot-runtime-capabilities'
import { replaceRuntimeEnvironmentRevisions } from '@/runtime/rpc/environment-revisions/runtime-environment-revision'
import { createCompatibleRuntimeStatusResponse } from '@/runtime/rpc/testing/runtime-compatibility-test-fixture'
import {
  cancelConnectorConnect,
  redeemConnectorLink,
  startConnectorConnect,
  useConnectorConnect
} from './connector-connect-state'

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
vi.mock('./bot-host-page', () => ({
  botHostHasPageBot: () => true,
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

it('returns a paired trip from the regular browser to the host that started it', async () => {
  await startConnectorConnect(bot.hostId, 'github', { bot, destination: 'regular' })

  expect(rpc).toHaveBeenCalledWith(
    target,
    'bots.connect.start',
    {
      source: 'github',
      switchAccount: false,
      returnTo: 'client'
    },
    { timeoutMs: undefined, expectedEnvironmentPairingRevision: 4 }
  )
  expect(openUrl).toHaveBeenCalledWith(url)
  expect(openPairedPage).not.toHaveBeenCalled()
  expect(openHostPage).not.toHaveBeenCalled()

  expect(await redeemConnectorLink('github', 'result')).toEqual({ ok: true, value: link })
  expect(rpc).toHaveBeenCalledWith(
    target,
    'bots.connect.redeem',
    {
      source: 'github',
      result: 'result'
    },
    { timeoutMs: undefined, expectedEnvironmentPairingRevision: 4 }
  )
})

it('runs a paired regular-browser trip without a bot workspace and returns only to that host', async () => {
  await startConnectorConnect(bot.hostId, 'github', { destination: 'regular' })

  expect(rpc).toHaveBeenCalledWith(
    target,
    'bots.connect.start',
    {
      source: 'github',
      switchAccount: false,
      returnTo: 'client'
    },
    { timeoutMs: undefined, expectedEnvironmentPairingRevision: 4 }
  )
  expect(openUrl).toHaveBeenCalledWith(url)
  expect(openPairedPage).not.toHaveBeenCalled()
  expect(openHostPage).not.toHaveBeenCalled()

  expect(await redeemConnectorLink('github', 'result')).toEqual({ ok: true, value: link })
  expect(rpc).toHaveBeenCalledWith(
    target,
    'bots.connect.redeem',
    {
      source: 'github',
      result: 'result'
    },
    { timeoutMs: undefined, expectedEnvironmentPairingRevision: 4 }
  )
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

it('declines a late paired return after the expiry timer clears its saved route', async () => {
  await startConnectorConnect(bot.hostId, 'github', { bot, destination: 'regular' })
  await vi.advanceTimersByTimeAsync(10 * 60_000)
  expect(localStorage.length).toBe(0)
  rpc.mockClear()

  expect(await redeemConnectorLink('github', 'result')).toEqual({ ok: false, error: 'expired' })
  expect(rpc).not.toHaveBeenCalled()
})

it('ends the active wait when its paired return is rejected after a pairing change', async () => {
  const { result } = renderHook(() => useConnectorConnect(bot.hostId, 'github'))
  await act(() => startConnectorConnect(bot.hostId, 'github', { bot, destination: 'regular' }))
  expect(result.current).toEqual({ status: 'waiting' })
  replaceRuntimeEnvironmentRevisions([{ ...pairing, pairingRevision: 5 }])
  rpc.mockClear()

  await act(async () => {
    expect(await redeemConnectorLink('github', 'result')).toEqual({ ok: false, error: 'expired' })
  })

  expect(result.current).toEqual({ status: 'failed', error: 'expired' })
  expect(rpc).not.toHaveBeenCalled()
})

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

it('rejects a regular-browser trip before an older paired host starts its loopback', async () => {
  capabilities([])
  const { result } = renderHook(() => useConnectorConnect(bot.hostId, 'github'))

  await act(() => startConnectorConnect(bot.hostId, 'github', { bot, destination: 'regular' }))

  expect(result.current).toEqual({ status: 'failed', error: 'update_host' })
  expect(rpc).not.toHaveBeenCalled()
  expect(openUrl).not.toHaveBeenCalled()
})

it('falls back to the host browser on older servers when no bot picker is available', async () => {
  capabilities([])
  await startConnectorConnect(bot.hostId, 'github', { destination: 'regular' })

  expect(rpc).toHaveBeenCalledWith(
    target,
    'bots.connect.start',
    {
      source: 'github',
      switchAccount: false
    },
    { timeoutMs: undefined, expectedEnvironmentPairingRevision: undefined }
  )
  expect(openHostPage).toHaveBeenCalledWith(bot.hostId, url, { bot: undefined, local: 'system' })
  expect(openUrl).not.toHaveBeenCalled()
})

it.each(['paired', undefined] as const)(
  'keeps the paired loopback with browser choice %s',
  async (destination) => {
    await startConnectorConnect(bot.hostId, 'github', { bot, destination })

    expect(rpc).toHaveBeenCalledWith(
      target,
      'bots.connect.start',
      {
        source: 'github',
        switchAccount: false
      },
      expect.anything()
    )
    expect(openUrl).not.toHaveBeenCalled()
  }
)

it('cancels the host trip if the chosen regular browser fails to open', async () => {
  openUrl.mockRejectedValueOnce(new Error('Browser did not open'))
  await startConnectorConnect(bot.hostId, 'github', { bot, destination: 'regular' })

  expect(rpc).toHaveBeenCalledWith(
    target,
    'bots.connect.cancel',
    { source: 'github' },
    { expectedEnvironmentPairingRevision: 4 }
  )
  expect(localStorage.length).toBe(0)
  expect(rpc.mock.calls.some(([, method]) => method === 'bots.connect.wait')).toBe(false)
})

it('releases a canceled trip before the regular browser opener returns', async () => {
  const opening = Promise.withResolvers<void>()
  const opened = Promise.withResolvers<void>()
  openUrl.mockImplementationOnce(() => {
    opened.resolve()
    return opening.promise
  })
  const start = startConnectorConnect(bot.hostId, 'github', { bot, destination: 'regular' })

  await opened.promise
  cancelConnectorConnect(bot.hostId, 'github')
  await start
  opening.resolve()

  expect(rpc).toHaveBeenCalledWith(
    target,
    'bots.connect.cancel',
    { source: 'github' },
    { expectedEnvironmentPairingRevision: 4 }
  )
  expect(localStorage.length).toBe(0)
  expect(rpc.mock.calls.some(([, method]) => method === 'bots.connect.wait')).toBe(false)
})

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

it.each(['linear', 'github'] as const)(
  'receives %s paired sign-in via local desktop loopback and forwards to the starting host',
  async (source) => {
    const { oauthLoopback, waited } = stubLoopback()
    const tripId = '11111111-1111-4111-8111-111111111111'
    const code = 'c'.repeat(43)
    rpc.mockImplementation(async (_target, method) => {
      switch (method) {
        case 'bots.connect.start':
          return { ok: true, value: { tripId, authorizeUrl: url, clientLoopback: true } }
        case 'bots.connect.wait':
          return { state: 'done', result: { ok: true, value: null } }
        case 'bots.connect.redeem':
          return { ok: true, value: link }
        default:
          return { ok: false, error: 'fixture' }
      }
    })

    const { result } = renderHook(() => useConnectorConnect(bot.hostId, source))
    await act(() => startConnectorConnect(bot.hostId, source, { bot, destination: 'regular' }))

    expect(oauthLoopback.open).toHaveBeenCalledWith({
      host: '127.0.0.1',
      port: 0,
      path: '/connector/done',
      mode: 'connector',
      expectedState: expect.stringMatching(CONNECTOR_CONNECT_CODE_PATTERN),
      requireState: true,
      timeoutMs: 10 * 60_000
    })
    const nonce = oauthLoopback.open.mock.calls[0]?.[0]?.expectedState ?? ''
    expect(rpc).toHaveBeenCalledWith(
      target,
      'bots.connect.start',
      {
        source,
        switchAccount: false,
        returnTo: 'client',
        clientLoopback: { port: 45_123, nonce }
      },
      { timeoutMs: undefined, expectedEnvironmentPairingRevision: 4 }
    )

    await act(async () => {
      waited.resolve({
        status: 'received',
        callbackUrl: `http://127.0.0.1:45123/connector/done?r=${code}&n=${nonce}`,
        query: `r=${code}&n=${nonce}`
      })
      await Promise.resolve()
    })

    await vi.waitFor(() => {
      expect(result.current).toEqual({ status: 'linked', link })
    })
    expect(localStorage.length).toBe(0)
    expect(rpc).toHaveBeenCalledWith(
      target,
      'bots.connect.redeem',
      { source, result: code },
      { timeoutMs: undefined, expectedEnvironmentPairingRevision: 4 }
    )
    expect(oauthLoopback.finish).toHaveBeenCalledWith({
      listenerId: 'L-1',
      outcome: { ok: true }
    })
  }
)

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

it('recovers via the local loopback callback after an expired deep link fails redemption', async () => {
  const { oauthLoopback, waited } = stubLoopback()
  const code = 'f'.repeat(43)
  rpc.mockImplementation(async (_target, method, params) => {
    switch (method) {
      case 'bots.connect.start':
        return { ok: true, value: { tripId: 'trip-1', authorizeUrl: url, clientLoopback: true } }
      case 'bots.connect.wait':
        return { state: 'done', result: { ok: true, value: null } }
      case 'bots.connect.redeem':
        return params.result === code ? { ok: true, value: link } : { ok: false, error: 'expired' }
      default:
        return { ok: false, error: 'fixture' }
    }
  })

  const { result } = renderHook(() => useConnectorConnect(bot.hostId, 'linear'))
  await act(() => startConnectorConnect(bot.hostId, 'linear', { bot, destination: 'regular' }))

  await act(async () => {
    expect(await redeemConnectorLink('linear', 'stale-deep-link')).toEqual({
      ok: false,
      error: 'expired'
    })
  })
  expect(result.current).toEqual({ status: 'failed', error: 'expired' })

  await act(async () => {
    waited.resolve({
      status: 'received',
      callbackUrl: `http://127.0.0.1:45123/connector/done?r=${code}&n=${'n'.repeat(43)}`,
      query: `r=${code}&n=${'n'.repeat(43)}`
    })
    await Promise.resolve()
  })

  await vi.waitFor(() => {
    expect(result.current).toEqual({ status: 'linked', link })
  })
  expect(oauthLoopback.finish).toHaveBeenCalledWith({
    listenerId: 'L-1',
    outcome: { ok: true }
  })
})

it('falls back to the orca:// deep link when loopback bind fails or an older host ignores clientLoopback', async () => {
  // 1. Desktop loopback bind fails (open returns null).
  const unavailable = stubLoopback()
  unavailable.oauthLoopback.open.mockResolvedValueOnce(null)
  await startConnectorConnect(bot.hostId, 'linear', { bot, destination: 'regular' })
  expect(rpc).toHaveBeenCalledWith(
    target,
    'bots.connect.start',
    { source: 'linear', switchAccount: false, returnTo: 'client' },
    { timeoutMs: undefined, expectedEnvironmentPairingRevision: 4 }
  )
  expect(await redeemConnectorLink('linear', 'result-1')).toEqual({ ok: true, value: link })

  // 2. Older paired host ignores clientLoopback (omits clientLoopback: true in start response).
  rpc.mockClear()
  const olderHost = stubLoopback()
  await startConnectorConnect(bot.hostId, 'linear', { bot, destination: 'regular' })
  expect(olderHost.oauthLoopback.cancel).toHaveBeenCalledWith({ listenerId: 'L-1' })
  expect(await redeemConnectorLink('linear', 'result-2')).toEqual({ ok: true, value: link })
})
