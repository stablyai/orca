// @vitest-environment happy-dom
import { beforeEach, expect, it, vi } from 'vitest'

const host = vi.hoisted(
  (): {
    capabilities: string[]
    connected: boolean
    refusals: Record<string, string>
    asked: string[]
    holdPanel?: (signal: AbortSignal | undefined) => Promise<string>
  } => ({ capabilities: [], connected: true, refusals: {}, asked: [] })
)
vi.mock('@/runtime/rpc/compatibility/runtime-compatibility-probe', () => ({
  ensureRuntimeEnvironmentCompatible: async () => ({
    runtimeId: 'server',
    capabilities: host.capabilities
  })
}))
vi.mock('@/runtime/rpc/environment-revisions/runtime-environment-revision', () => ({
  captureRuntimeEnvironmentRequestRevision: () => undefined
}))
vi.mock('@/runtime/rpc/calls/runtime-rpc-environment-call', () => ({
  callRuntimeEnvironmentWithRevision: async ({
    environmentId,
    method,
    signal
  }: {
    environmentId: string
    method: string
    signal?: AbortSignal
  }) => {
    host.connected = false
    host.asked.push(environmentId)
    const code = host.refusals[environmentId]
    if (code) {
      return { ok: false, error: { code, message: code } }
    }
    const value =
      method === 'bots.plugin.panelRequest'
        ? { output: host.holdPanel ? await host.holdPanel(signal) : environmentId }
        : undefined
    return { ok: true, result: { ok: true, value } }
  }
}))

import { createPluginFrameEnvelopeHandler } from '@/components/plugins/frames/plugin-frame-host'
import { pluginCancel, pluginRequest } from '#shared/plugins/frames/plugin-protocol'
import { botSlackCalls } from './bot-connector-host-calls'
import { slackGrantCalls } from './slack-grant-calls'

beforeEach(() => {
  host.capabilities = []
  host.connected = true
  host.refusals = {}
  host.asked = []
  host.holdPanel = undefined
})

it('keeps a missing workspace from reaching an older paired host’s unscoped removal', async () => {
  const result = await botSlackCalls('runtime:server').remove(
    { botId: 'bot-1', teamId: 'T2' },
    true
  )
  expect(result.ok).toBe(false)
  expect(host.connected).toBe(true)
})

it('sends a single-use Slack token past servers with bots off, and never past any other failure', async () => {
  const servers = ['runtime:a', 'runtime:b', 'runtime:c'] as const
  host.refusals = { a: 'bots_disabled' }
  const saved = await slackGrantCalls(servers).save({ refreshToken: 'xoxe-1' })
  expect(saved).toMatchObject({ hostId: 'runtime:b', result: { ok: true } })
  expect(host.asked).toEqual(['a', 'b'])

  host.asked = []
  host.refusals = { a: 'bots_disabled', b: 'runtime_timeout' }
  const lost = await slackGrantCalls(servers).save({ refreshToken: 'xoxe-2' })
  expect(lost).toMatchObject({ hostId: 'runtime:b', result: { ok: false } })
  expect(host.asked).toEqual(['a', 'b'])
})

it('routes a connector frame request only to its bot host, leaving sidebar calls local', async () => {
  const send = (
    connector: boolean,
    method = 'plugin.request',
    params: unknown = { name: 'read' }
  ) =>
    new Promise<unknown>((resolve) => {
      const frame = { postMessage: resolve }
      const handle = createPluginFrameEnvelopeHandler({
        surface: 'panel',
        getFrameWindow: () => frame,
        getSessionToken: () => 'session',
        callHostMethod: async () => ({ ok: true, value: { output: 'local' } }),
        ...(connector
          ? {
              connectorRequest: {
                requestHostId: 'runtime:bot-host' as const,
                pluginKey: 'acme.my-app',
                contributionId: 'details'
              }
            }
          : {})
      })
      handle(pluginRequest(1, method, params), {
        userActivation: true,
        transport: 'guest',
        gesture: 1
      })
    })
  expect(await send(true)).toEqual({ orca: 1, kind: 'res', id: 1, result: { output: 'bot-host' } })
  expect(await send(false)).toMatchObject({ kind: 'res', result: { output: 'local' } })
  expect(await send(true, 'shell.openExternal', { url: 'https://example.test/' })).toMatchObject({
    kind: 'res',
    result: { output: 'local' }
  })
  expect(host.asked).toEqual(['bot-host'])
})

it.each(['retire', 'cancel'] as const)(
  'aborts a pending connector request and discards its late reply on %s',
  async (cause) => {
    const lifetime = new AbortController()
    const entered = Promise.withResolvers<AbortSignal | undefined>()
    const reply = Promise.withResolvers<string>()
    const settled = Promise.withResolvers<void>()
    host.holdPanel = (signal) => {
      entered.resolve(signal)
      return reply.promise
    }
    const received: unknown[] = []
    const frame = {
      postMessage: (message: unknown) => {
        received.push(message)
      }
    }
    const handle = createPluginFrameEnvelopeHandler({
      surface: 'panel',
      getFrameWindow: () => frame,
      getSessionToken: () => 'session',
      connectorSignal: lifetime.signal,
      connectorRequest: {
        requestHostId: 'runtime:bot-host',
        pluginKey: 'acme.my-app',
        contributionId: 'details'
      },
      trackHostCall: () => settled.resolve
    })
    const context = { userActivation: false, transport: 'guest' } as const
    handle(pluginRequest(1, 'plugin.request', { name: 'read' }), context)
    const signal = await entered.promise
    if (cause === 'retire') {
      lifetime.abort()
    } else {
      handle(pluginCancel(1), context)
    }
    reply.resolve('stale')
    await settled.promise
    expect(signal?.aborted).toBe(true)
    expect(received).toEqual([])
  }
)
