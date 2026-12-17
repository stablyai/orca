import { createFakeRpcClient } from '../test-support/bridge-host-test-fakes'
import {
  createFakeBridgePortPair,
  disposeBridgePortPair
} from '../bridge/test-support/bridge-port-pair-test-harness'
import {
  installSecretKeyBridge,
  sendPageSecret
} from '../../terminal/key-input/terminal-secret-store.web'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import { secretKeyRoute } from '../../terminal/key-input/secret-key-route'
import { expect, it, vi } from 'vitest'
import { createSecretKeySession } from './serve-secret-key'
import { secretKeyParams, secretKeyResult } from '../bridge/native-capabilities/bridge-secret-keys'

const { unlock } = vi.hoisted(() => ({ unlock: vi.fn<() => Promise<string>>() }))
vi.mock('../../../modules/orca-secret-keys/src', () => ({ OrcaSecretKeys: { readSecret: unlock } }))
vi.mock('react-native', () => ({
  Platform: { OS: 'android' },
  AppState: { currentState: 'active' }
}))
vi.mock('../../i18n/mobile-i18n', () => ({ translate: () => 'Unlock' }))
vi.mock('../../terminal/key-input/terminal-custom-keys', () => ({
  readStoredCustomKeys: async () => [
    { id: 'custom-1', label: 'demo', secret: true, enter: true, bytes: '' }
  ]
}))

it('keeps unlocked text out of page replies and discards it across a reconnect', async () => {
  let generation = 1
  const delivered: unknown[] = []
  let installationId = 'first'
  const client: RpcClient = {
    ...createFakeRpcClient(),
    getGeneration: () => generation,
    sendRequest: async (method, params, options) => {
      if (method === 'mobileRelay.hosts.list') {
        return {
          id: 'list',
          ok: true,
          result: {
            hosts: [
              {
                hostId: 'runtime:box',
                label: 'Box',
                health: 'available',
                relay: 'ready',
                installationId
              }
            ]
          }
        }
      }
      await Promise.resolve()
      options?.beforeSend?.()
      delivered.push({ params, envelope: options?.envelope })
      return { id: 'send', ok: true, result: { send: { accepted: true } } }
    }
  }
  const capabilities = ['mobile.desktop-relay.v1', 'mobile.relay-terminal-installation.v1']
  const route = (host: `runtime:${string}` | null) =>
    secretKeyRoute(client, 'computer', capabilities, host)
  const { serve } = createSecretKeySession(
    route,
    () => null,
    () => true
  )
  const send = () =>
    serve({ action: 'authorize', executionHost: 'runtime:box', id: 'custom-1', terminal: 'term-1' })
  unlock.mockImplementationOnce(async () => {
    generation++
    return 'stale'
  })
  expect(await send()).toEqual({ ok: false, code: 'ERR_AUTH_CANCELLED' })
  unlock.mockRejectedValueOnce(
    Object.assign(new Error('cancelled'), { code: 'ERR_AUTH_CANCELLED' })
  )
  expect(await send()).toEqual({ ok: false, code: 'ERR_AUTH_CANCELLED' })
  const authorize = async () => {
    unlock.mockResolvedValueOnce('example')
    const result = secretKeyResult.parse(await send())
    if (!result.ok || result.ticket === undefined) {
      throw new Error('Expected a ticket')
    }
    return result.ticket
  }
  const abandoned = await authorize()
  expect(delivered).toEqual([])
  await serve({ action: 'cancel', ticket: abandoned })
  await serve({ action: 'commit', ticket: abandoned })
  expect(delivered).toEqual([])
  const replaced = await authorize()
  installationId = 'replacement'
  expect(await serve({ action: 'validate', ticket: replaced })).toEqual({
    ok: false,
    code: 'ERR_AUTH_CANCELLED'
  })
  const changedAfterValidation = await authorize()
  expect(await serve({ action: 'validate', ticket: changedAfterValidation })).toEqual({ ok: true })
  installationId = 'different'
  await route('runtime:box')
  expect(await serve({ action: 'commit', ticket: changedAfterValidation })).toEqual({
    ok: false,
    code: 'ERR_AUTH_CANCELLED'
  })
  expect(delivered).toEqual([])
  installationId = 'replacement'
  const active = await authorize()
  expect(await serve({ action: 'validate', ticket: active })).toEqual({ ok: true })
  expect(await serve({ action: 'commit', ticket: active })).toEqual({ ok: true })
  expect(await serve({ action: 'commit', ticket: active })).toEqual({
    ok: false,
    code: 'ERR_AUTH_CANCELLED'
  })
  expect(delivered).toEqual([
    {
      params: { terminal: 'term-1', text: 'example\r', enter: false, requireWriteSettlement: true },
      envelope: { executionHost: 'runtime:box', expectedRelayInstallationId: 'replacement' }
    }
  ])
  const switching = await authorize()
  expect(await serve({ action: 'validate', ticket: switching })).toEqual({ ok: true })
  const committing = serve({ action: 'commit', ticket: switching })
  await serve({ action: 'cancel', ticket: switching })
  expect(await committing).toEqual({ ok: false, code: 'ERR_AUTH_CANCELLED' })
  expect(delivered).toHaveLength(1)
  expect(secretKeyResult.safeParse({ ok: true, value: 'example' }).success).toBe(false)
})

it('releases page input on a switch before validation or native cancellation returns', async () => {
  const delivered: unknown[] = []
  const client: RpcClient = {
    ...createFakeRpcClient(),
    sendRequest: async (_method, params, options) => {
      options?.beforeSend?.()
      delivered.push(params)
      return { id: 'send', ok: true, result: { send: { accepted: true } } }
    }
  }
  const selection = new AbortController()
  const refresh = Promise.withResolvers<void>()
  let checking = false
  const session = createSecretKeySession(
    async () => {
      if (checking) {
        selection.abort()
        await refresh.promise
      }
      return { client, name: 'computer' }
    },
    () => null,
    () => true
  )
  const pair = createFakeBridgePortPair({
    serveNativeVerb: async (_verb, params) => {
      if (secretKeyParams.parse(params).action === 'cancel') {
        await refresh.promise
      }
      return session.serve(params)
    }
  })
  try {
    await pair.flush()
    installSecretKeyBridge(pair.client)
    unlock.mockResolvedValueOnce('discard after switch')
    expect(
      await sendPageSecret(
        'custom-1',
        'term-1',
        null,
        async () => {
          checking = true
          return true
        },
        () => true,
        selection.signal,
        (write) => write(() => true)
      )
    ).toBe(false)
    expect(delivered).toEqual([])
    refresh.resolve()
    checking = false
    unlock.mockResolvedValueOnce('current')
    expect(
      await sendPageSecret(
        'custom-1',
        'term-2',
        null,
        async () => true,
        () => true,
        new AbortController().signal,
        (write) => write(() => true)
      )
    ).toBe(true)
    expect(delivered).toEqual([
      { terminal: 'term-2', text: 'current\r', enter: false, requireWriteSettlement: true }
    ])
    expect(pair.toPage.join('')).not.toContain('discard after switch')
  } finally {
    refresh.resolve()
    session.dispose()
    await disposeBridgePortPair(pair)
  }
})

it('settles native validation when the ticket is cleared during a host refresh', async () => {
  const started = Promise.withResolvers<void>()
  const refresh = Promise.withResolvers<void>()
  const client = createFakeRpcClient()
  let checking = false
  const session = createSecretKeySession(
    async () => {
      if (checking) {
        started.resolve()
        await refresh.promise
      }
      return { client, name: 'computer' }
    },
    () => null,
    () => true
  )
  try {
    unlock.mockResolvedValueOnce('discard')
    const result = secretKeyResult.parse(
      await session.serve({
        action: 'authorize',
        executionHost: null,
        id: 'custom-1',
        terminal: 'term-1'
      })
    )
    if (!result.ok || result.ticket === undefined) {
      throw new Error('Expected a ticket')
    }
    checking = true
    const validation = session.serve({ action: 'validate', ticket: result.ticket })
    await started.promise
    session.dispose()
    expect(await validation).toEqual({ ok: false, code: 'ERR_AUTH_CANCELLED' })
  } finally {
    refresh.resolve()
    session.dispose()
  }
})

it('reports an unsupported desktop through the secret bridge before unlocking', async () => {
  const client = createFakeRpcClient()
  const session = createSecretKeySession(
    (host) => secretKeyRoute(client, 'computer', ['mobile.desktop-relay.v1'], host),
    () => null,
    () => true
  )
  const result = await session.serve({
    action: 'authorize',
    executionHost: 'runtime:box',
    id: 'custom-1',
    terminal: 'term-1'
  })
  expect(secretKeyResult.parse(result)).toEqual({ ok: false, code: 'ERR_RELAY_UNSUPPORTED' })
})
