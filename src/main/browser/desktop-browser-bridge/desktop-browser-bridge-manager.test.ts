import { describe, expect, it, vi } from 'vitest'
import type { DesktopBrowserBridgeUnroutedReason } from '../../../shared/browser/client-hosting/desktop-browser-bridge-protocol'
import type { RuntimeRpcResponse } from '../../../shared/remote-runtime/rpc/runtime-rpc-envelope'
import {
  DesktopBrowserBridgeManager,
  type DesktopBrowserBridgeCandidate
} from './desktop-browser-bridge-manager'

type FakeStream = {
  unroutedReason: DesktopBrowserBridgeUnroutedReason | undefined
  closed: boolean
  emit: (result: unknown) => void
}

describe('DesktopBrowserBridgeManager routing state transitions', () => {
  it('immediately revokes active commands on This-device routing, drops unsolicited events while status-only, and reattaches on SSH-host routing', async () => {
    let candidates: DesktopBrowserBridgeCandidate[] = [
      { environmentId: 'env-1', targetId: 'ssh-1', hostLabel: 'devbox' }
    ]
    let supportsUnroutedStatus = true
    const streams: FakeStream[] = []
    let revokedSignal: AbortSignal | undefined
    const execute = vi.fn(
      (_candidate: DesktopBrowserBridgeCandidate, _request: unknown, signal: AbortSignal) => {
        revokedSignal = signal
        return new Promise<{ ok: true; result: unknown }>(() => {})
      }
    )

    const setTimer = vi.fn((run: () => void, delayMs: number) => setTimeout(run, delayMs))
    const supportsBridge = vi.fn(
      async (_environmentId: string, unroutedReason?: DesktopBrowserBridgeUnroutedReason) =>
        unroutedReason ? supportsUnroutedStatus : true
    )
    const manager = new DesktopBrowserBridgeManager({
      listCandidates: () => candidates,
      supportsBridge,
      subscribe: (_environmentId, unroutedReason) => async (callbacks) => {
        const stream: FakeStream = {
          unroutedReason,
          closed: false,
          emit: (result) =>
            callbacks.onResponse({
              id: `resp-${streams.length}`,
              ok: true,
              result,
              _meta: { runtimeId: 'rt-1' }
            } satisfies RuntimeRpcResponse<unknown>)
        }
        streams.push(stream)
        return {
          requestId: `sub-${streams.length}`,
          sendBinary: () => false,
          close: () => {
            stream.closed = true
          }
        }
      },
      execute,
      log: () => {},
      setTimer
    })

    // 1. Active routed attachment serves commands.
    manager.reconcile()
    await vi.waitFor(() => expect(streams).toHaveLength(1))
    expect(streams[0].unroutedReason).toBeUndefined()
    streams[0].emit({ type: 'ready', attachmentId: 'att-1' })
    expect(manager.isAttached('env-1')).toBe(true)

    streams[0].emit({
      type: 'request',
      requestId: 'req-1',
      method: 'browser.tabList',
      params: {}
    })
    await vi.waitFor(() => expect(execute).toHaveBeenCalledTimes(1))
    expect(revokedSignal?.aborted).toBe(false)

    // 2. Switching to This-device routing immediately detaches and aborts in-flight work,
    //    then opens a status-only subscription that refuses any unexpected host request.
    candidates = [
      { environmentId: 'env-1', targetId: 'ssh-1', hostLabel: 'devbox', unroutedReason: 'global' }
    ]
    manager.reconcile()
    await vi.waitFor(() => expect(streams).toHaveLength(2))
    expect(streams[0].closed).toBe(true)
    expect(revokedSignal?.aborted).toBe(true)
    expect(streams[1].unroutedReason).toBe('global')

    streams[1].emit({ type: 'ready', attachmentId: 'att-2' })
    expect(manager.isAttached('env-1')).toBe(false)

    streams[1].emit({
      type: 'request',
      requestId: 'req-hostile',
      method: 'browser.tabList',
      params: {}
    })
    expect(streams[1].closed).toBe(true)
    expect(execute).toHaveBeenCalledTimes(1)

    // 3. Older orcad lacking unrouted-status support is never sent an unroutedReason attach or polled on a timer.
    setTimer.mockClear()
    supportsUnroutedStatus = false
    candidates = [
      { environmentId: 'env-1', targetId: 'ssh-1', hostLabel: 'devbox', unroutedReason: 'host' }
    ]
    manager.reconcile()
    await vi.waitFor(() => expect(supportsBridge).toHaveBeenCalledWith('env-1', 'host'))
    await Promise.resolve()
    expect(streams).toHaveLength(2)
    expect(setTimer).not.toHaveBeenCalled()

    // 4. Switching back to SSH-host routing reattaches immediately even after unsupported backoff.
    candidates = [{ environmentId: 'env-1', targetId: 'ssh-1', hostLabel: 'devbox' }]
    manager.reconcile()
    await vi.waitFor(() => expect(streams).toHaveLength(3))
    expect(streams[2].unroutedReason).toBeUndefined()
    streams[2].emit({ type: 'ready', attachmentId: 'att-3' })
    expect(manager.isAttached('env-1')).toBe(true)

    manager.dispose()
    expect(streams[2].closed).toBe(true)
  })
})
