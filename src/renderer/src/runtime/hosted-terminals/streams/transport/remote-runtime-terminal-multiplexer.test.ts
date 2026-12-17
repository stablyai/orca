import { afterEach, expect, it, vi } from 'vitest'
import { toRemoteRuntimePtyId } from '../../../../../../shared/remote-runtime/remote-runtime-pty-id'
import {
  decodeTerminalStreamFrame,
  TerminalStreamOpcode
} from '../../../../../../shared/terminal/stream/terminal-stream-protocol'
import { replaceRuntimeEnvironmentRevisions } from '../../../rpc/environment-revisions/runtime-environment-revision'
import {
  recordRuntimeSubscription,
  stubRuntimeEnvironmentBridge,
  type RecordedRuntimeSubscriptionCallbacks
} from '../../../rpc/testing/runtime-environment-bridge-fixture'
import { subscribeToRuntimeTerminalData } from '../runtime-terminal-data-subscription'
import { RemoteRuntimeTerminalMultiplexer } from './remote-runtime-terminal-multiplexer'

afterEach(() => {
  replaceRuntimeEnvironmentRevisions([])
  vi.unstubAllGlobals()
})

it.each(['before opening', 'during setup'])(
  'refuses a WSL observer when its parent is replaced %s',
  async (when) => {
    const host = { id: 'server', createdAt: 1, pairingRevision: 7 }
    replaceRuntimeEnvironmentRevisions([host])
    const wsl = 'relayed-wsl:server:wsl%3AUbuntu'
    const ptyId = toRemoteRuntimePtyId('term_123', wsl)
    let subscribed = false
    stubRuntimeEnvironmentBridge({
      subscribe: async (
        {
          selector,
          expectedEnvironmentPairingRevision
        }: { selector: string; expectedEnvironmentPairingRevision?: number },
        callbacks: RecordedRuntimeSubscriptionCallbacks
      ) => {
        if (selector !== wsl) {
          throw new Error('Wrong execution host')
        }
        if (when === 'before opening' && expectedEnvironmentPairingRevision === 7) {
          throw new Error('Runtime environment pairing changed')
        }
        callbacks.onResponse({ ok: true, result: { type: 'ready' } })
        if (when === 'during setup') {
          replaceRuntimeEnvironmentRevisions([host], { retired: [host.id], sameHost: [] })
        }
        return {
          unsubscribe() {},
          sendBinary(bytes: Uint8Array) {
            subscribed ||=
              decodeTerminalStreamFrame(bytes)?.opcode === TerminalStreamOpcode.Subscribe
          }
        }
      }
    })
    await expect(subscribeToRuntimeTerminalData(ptyId, 'observer', () => {})).rejects.toThrow(
      /pairing changed|removed or replaced/
    )
    expect(subscribed).toBe(false)
  }
)

it('aborts an observer before the registry import can subscribe', async () => {
  const controller = new AbortController()
  replaceRuntimeEnvironmentRevisions([{ id: 'server', createdAt: 1 }])
  const pending = subscribeToRuntimeTerminalData(
    toRemoteRuntimePtyId('term_123', 'server'),
    'observer',
    () => {},
    { signal: controller.signal }
  )
  controller.abort()
  await expect(pending).rejects.toBe(controller.signal.reason)
})

it('detaches only the aborted observer while a sibling still awaits Ready', async () => {
  const transport = recordRuntimeSubscription()
  stubRuntimeEnvironmentBridge(transport)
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
})
