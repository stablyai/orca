import { expect, it, vi } from 'vitest'
import {
  recordRuntimeSubscription,
  stubRuntimeEnvironmentBridge
} from '../../../rpc/testing/runtime-environment-bridge-fixture'
import { RemoteRuntimeTerminalMultiplexer } from './remote-runtime-terminal-multiplexer'

it('detaches only the aborted observer while a sibling still awaits Ready', async () => {
  const transport = recordRuntimeSubscription()
  stubRuntimeEnvironmentBridge(transport)
  try {
    const mux = new RemoteRuntimeTerminalMultiplexer('host', () => {})
    const controller = new AbortController()
    const closed: string[] = []
    const watch = (terminal: string, signal?: AbortSignal) =>
      mux.subscribeTerminal({
        terminal,
        signal,
        client: { id: 'observer', type: 'desktop' },
        callbacks: {
          onData: () => {},
          onSnapshot: () => {},
          onTransportClose: () => closed.push(terminal)
        }
      })
    const lost = watch('lost', controller.signal)
    const kept = watch('kept')
    await Promise.resolve()
    controller.abort()
    await expect(lost).rejects.toBe(controller.signal.reason)
    transport.respond({ ok: true, result: { type: 'ready' } })
    await kept
    transport.callbacks().onClose?.()
    expect(closed).toEqual(['kept'])
  } finally {
    vi.unstubAllGlobals()
  }
})
