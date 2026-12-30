import {
  createFakeRpcClient,
  rpcSuccess
} from '../../../mobile-web-shell/test-support/bridge-host-test-fakes'
import { describe, expect, it, vi } from 'vitest'
import {
  AGENT_SESSION_LIVE_TEXT_VIEWER_RUNTIME_CAPABILITY,
  AGENT_SESSION_TEXT_APPEND_RUNTIME_CAPABILITY,
  AGENT_SESSION_SUBSCRIBE_INSTALLS_HOST_RUNTIME_CAPABILITY
} from '../../../../../src/shared/agent-session/capabilities/agent-session-runtime-capabilities'
import { recordRuntimeStatusProbe } from '../../../transport/connection/runtime-status-probe'
import type { RpcClient } from '../../../transport/rpc/rpc-client-contract'
import { cachedHostSubscribeCapabilities } from './mobile-structured-subscribe-capabilities'
import {
  startMobileTranscriptHold,
  subscribeTranscriptAfterHold
} from './mobile-structured-transcript-subscription'

const noop = () => {}
const sub = (client: RpcClient, held: Promise<unknown> | null) =>
  subscribeTranscriptAfterHold(client, held, () => false)({ sessionId: 'sess-1' }, noop, noop, noop)

function makeClient(opts: {
  probed?: readonly string[] | null
  statusCaps?: readonly string[]
  onHold?: () => Promise<void>
  onStatus?: () => Promise<void>
}) {
  const calls: string[] = []
  const subscribed: string[] = []
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: transcript hold/subscribe tests only call getState, getGeneration, sendRequest, subscribe, and onStateChange.
  const client = {
    getState: () => 'connected' as const,
    getGeneration: () => 1,
    sendRequest: vi.fn(async (method: string) => {
      calls.push(method)
      if (method === 'status.get') {
        await opts.onStatus?.()
        return {
          ok: true as const,
          result: { protocolVersion: 1, capabilities: [...(opts.statusCaps ?? [])] }
        }
      }
      if (method === 'agentSession.hold') {
        await opts.onHold?.()
      }
      return { ok: true as const, result: {} }
    }),
    subscribe: vi.fn((method: string) => {
      subscribed.push(method)
      return noop
    }),
    onStateChange: () => noop
  } as unknown as RpcClient
  if (opts.probed !== undefined) {
    recordRuntimeStatusProbe(
      client,
      opts.probed === null ? null : { protocolVersion: 1, capabilities: [...opts.probed] }
    )
  }
  return { client, calls, subscribed }
}

describe('mobile skip-hold-RTT lifecycle', () => {
  it('orders legacy hold -> subscribe -> release and avoids re-probing recorded null status', async () => {
    let resolveHold!: () => void
    const { client, calls, subscribed } = makeClient({
      probed: null,
      onHold: () => new Promise<void>((r) => (resolveHold = r))
    })
    expect(cachedHostSubscribeCapabilities(client)?.subscribeInstallsHost).toBe(false)
    const hold = startMobileTranscriptHold(client, 'sess-1', 'holder-1', () => false)
    expect(calls).toEqual(['agentSession.hold'])
    const pending = sub(client, hold.held)
    expect(subscribed).toEqual([])
    resolveHold()
    await pending
    expect(subscribed).toEqual(['agentSession.subscribe'])
    hold.release()
    await vi.waitFor(() => expect(calls).toEqual(['agentSession.hold', 'agentSession.release']))
  })

  it('probes cold cache, skips hold on capable hosts, and never leaks hold if ended before probe lands', async () => {
    const modern = makeClient({
      statusCaps: [AGENT_SESSION_SUBSCRIBE_INSTALLS_HOST_RUNTIME_CAPABILITY]
    })
    const modernHold = startMobileTranscriptHold(modern.client, 'sess-1', 'holder-1', () => false)
    await sub(modern.client, modernHold.held)
    modernHold.release()
    await Promise.resolve()
    expect(modern.calls).toEqual(['status.get'])
    expect(modern.subscribed).toEqual(['agentSession.subscribe'])

    let finishStatus!: () => void
    let ended = false
    const cancelled = makeClient({
      statusCaps: [],
      onStatus: () => new Promise<void>((r) => (finishStatus = r))
    })
    const hold = startMobileTranscriptHold(cancelled.client, 'sess-1', 'holder-1', () => ended)
    ended = true
    hold.release()
    finishStatus()
    await hold.held
    expect(cancelled.calls).toEqual(['status.get'])
  })
})

function reconnect(extraCapabilities: readonly string[] = []) {
  let generation = 1
  const client = createFakeRpcClient({ getGeneration: () => generation })
  const capabilities = [
    AGENT_SESSION_SUBSCRIBE_INSTALLS_HOST_RUNTIME_CAPABILITY,
    AGENT_SESSION_TEXT_APPEND_RUNTIME_CAPABILITY,
    ...extraCapabilities
  ]
  recordRuntimeStatusProbe(client, { capabilities })
  startMobileTranscriptHold(client, 'sess-1', 'old', () => false).release()
  generation++
  let ended = false
  const restart = vi.fn()
  const hold = startMobileTranscriptHold(client, 'sess-1', 'new', () => ended, restart)
  const subscribe = subscribeTranscriptAfterHold(
    client,
    hold.held,
    () => ended,
    noop,
    hold.onSubscribeError
  )
  const pending = subscribe(
    { sessionId: 'sess-1', capabilities: hold.cached?.textAppend ?? undefined },
    noop,
    noop,
    noop
  )
  const stop = () => {
    ended = true
    hold.release()
    void pending.then((stream) => stream.unsubscribe())
  }
  return {
    client,
    capabilities,
    restart,
    stop,
    refresh: hold.capabilities,
    advance: () => generation++
  }
}

it('opens immediately while refreshing, then renegotiates a downgrade with a legacy hold', async () => {
  const { client, restart, stop, refresh } = reconnect()
  expect(client.requests[0]?.method).toBe('status.get')
  expect(client.streams[0]?.params).toEqual({
    sessionId: 'sess-1',
    capabilities: { textAppend: 1 }
  })
  client.requests[0]!.resolve(rpcSuccess('changed', { capabilities: [] }))
  await refresh
  expect(restart).toHaveBeenCalled()
  stop()
  const legacy = startMobileTranscriptHold(client, 'sess-1', 'legacy', () => false)
  expect(legacy.cached?.textAppend).toBeNull()
  expect(client.requests[1]?.method).toBe('agentSession.hold')
  client.requests[1]!.resolve(rpcSuccess('held', {}))
  await sub(client, legacy.held)
  expect(client.streams[0]?.unsubscribes).toBe(1)
  expect(client.streams[1]?.params).toEqual({ sessionId: 'sess-1' })
  legacy.release()
})

it('keeps live text when ownership is only unknown during attach or close', async () => {
  const { client, capabilities, restart, stop, refresh } = reconnect([
    AGENT_SESSION_LIVE_TEXT_VIEWER_RUNTIME_CAPABILITY
  ])
  expect(client.streams[0]?.method).toBe('agentSession.subscribe')
  client.streams[0]!.emit({
    type: 'error',
    error: { code: 'agent_session_ownership_unknown' }
  })
  expect(restart).not.toHaveBeenCalled()
  client.requests[0]!.resolve(rpcSuccess('late', { capabilities }))
  await refresh
  const cached = cachedHostSubscribeCapabilities(client)
  expect(cached?.liveTextViewer).toBe(true)
  expect(cached?.textAppend).toEqual({ textAppend: 1 })
  expect(restart).not.toHaveBeenCalled()
  stop()
  const later = startMobileTranscriptHold(client, 'sess-1', 'later', () => false)
  expect(later.cached?.liveTextViewer).toBe(true)
  expect(later.cached?.textAppend).toEqual({ textAppend: 1 })
  later.release()
})

it('falls back once on a refused capability even when a late status still advertises it', async () => {
  const { client, capabilities, restart, stop, refresh } = reconnect()
  expect(client.streams[0]?.method).toBe('agentSession.subscribe')
  client.streams[0]!.emit({ type: 'error', error: { code: 'invalid_argument' } })
  expect(restart).toHaveBeenCalled()
  client.requests[0]!.resolve(rpcSuccess('late', { capabilities }))
  await refresh
  expect(cachedHostSubscribeCapabilities(client)?.textAppend).toBeNull()
  stop()
})

it.each(['cancel', 'cutover', 'unchanged'])(
  'keeps the refresh from restarting on %s',
  async (action) => {
    const { client, restart, stop, refresh, advance, capabilities } = reconnect()
    expect(client.streams[0]?.method).toBe('agentSession.subscribe')
    if (action === 'cancel') {
      stop()
    } else if (action === 'cutover') {
      advance()
    }
    client.requests[0]!.resolve(
      rpcSuccess('old', {
        capabilities: action === 'unchanged' ? capabilities : []
      })
    )
    await refresh
    if (action === 'cutover') {
      expect(cachedHostSubscribeCapabilities(client)).toBeNull()
    }
    expect(restart).not.toHaveBeenCalled()
    if (action !== 'cancel') {
      stop()
    }
    await Promise.resolve()
    expect(client.streams[0]?.unsubscribes).toBe(1)
  }
)
