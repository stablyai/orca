import { describe, expect, it, vi } from 'vitest'
import { AGENT_SESSION_SUBSCRIBE_INSTALLS_HOST_RUNTIME_CAPABILITY } from '../../../../../src/shared/agent-session/capabilities/agent-session-runtime-capabilities'
import { recordRuntimeStatusProbe } from '../../../transport/connection/runtime-status-probe'
import type { RpcClient } from '../../../transport/rpc/rpc-client-contract'
import { cachedHostSubscribeCapabilities } from './mobile-structured-subscribe-capabilities'
import {
  startMobileTranscriptHold,
  subscribeTranscriptAfterHold
} from './mobile-structured-transcript-subscription'

const noop = () => {}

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
  it('subscribes synchronously on RTT #1 without hold or release when capability is cached', async () => {
    const { client, calls, subscribed } = makeClient({
      probed: [AGENT_SESSION_SUBSCRIBE_INSTALLS_HOST_RUNTIME_CAPABILITY]
    })
    const hold = startMobileTranscriptHold(client, 'sess-1', 'holder-1', () => false)
    expect(hold.held).toBeNull()
    const pending = subscribeTranscriptAfterHold(client, hold.held, () => false)(
      { sessionId: 'sess-1' },
      noop,
      noop,
      noop
    )
    expect(subscribed).toEqual(['agentSession.subscribe'])
    await pending
    hold.release()
    await Promise.resolve()
    expect(calls).toEqual([])
  })

  it('orders legacy hold -> subscribe -> release and avoids re-probing recorded null status', async () => {
    let resolveHold!: () => void
    const { client, calls, subscribed } = makeClient({
      probed: null,
      onHold: () => new Promise<void>((r) => (resolveHold = r))
    })
    expect(cachedHostSubscribeCapabilities(client)?.subscribeInstallsHost).toBe(false)
    const hold = startMobileTranscriptHold(client, 'sess-1', 'holder-1', () => false)
    expect(calls).toEqual(['agentSession.hold'])
    const pending = subscribeTranscriptAfterHold(client, hold.held, () => false)(
      { sessionId: 'sess-1' },
      noop,
      noop,
      noop
    )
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
    await subscribeTranscriptAfterHold(modern.client, modernHold.held, () => false)(
      { sessionId: 'sess-1' },
      noop,
      noop,
      noop
    )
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
