// @vitest-environment happy-dom
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { CONNECTOR_SIGN_IN_ON_PHONE_RUNTIME_CAPABILITY } from '../../../shared/bot-runtime-capabilities'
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
    expect.anything()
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
    expect.anything()
  )
})

it('rejects a regular-browser trip before an older paired host starts its loopback', async () => {
  capabilities([])
  const { result } = renderHook(() => useConnectorConnect(bot.hostId, 'github'))

  await act(() => startConnectorConnect(bot.hostId, 'github', { bot, destination: 'regular' }))

  expect(result.current).toEqual({ status: 'failed', error: 'update_host' })
  expect(rpc).not.toHaveBeenCalled()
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

  expect(rpc).toHaveBeenCalledWith(target, 'bots.connect.cancel', { source: 'github' })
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

  expect(rpc).toHaveBeenCalledWith(target, 'bots.connect.cancel', { source: 'github' })
  expect(rpc.mock.calls.some(([, method]) => method === 'bots.connect.wait')).toBe(false)
})
