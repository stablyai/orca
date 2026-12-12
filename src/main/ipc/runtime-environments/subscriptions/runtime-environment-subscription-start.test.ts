import { EventEmitter } from 'node:events'
import { expect, it, vi } from 'vitest'
import { subscribeRuntimeEnvironmentFromPreload } from '../../../../preload/runtime/runtime-environment-subscriptions'
import { RemoteRuntimeClientError } from '../../../../shared/remote-runtime/remote-runtime-client-error'
import { subscribeRuntimeEnvironmentForDocument } from './runtime-environment-document-subscription'

it('delivers the startup refusal code across IPC even when its message contains no machine token', async () => {
  const request = { selector: 'host', method: 'terminal.multiplex', subscriptionId: 'terminal' }
  const ipc = {
    async invoke() {
      try {
        return structuredClone(
          await subscribeRuntimeEnvironmentForDocument(
            {
              getUserDataPath: () => {
                throw new RemoteRuntimeClientError(
                  'remote_runtime_busy',
                  'Please try again in a moment.'
                )
              },
              pendingSubscriptions: new Map(),
              remoteRuntimeSubscriptions: new Map(),
              recordLayoutFrame: vi.fn()
            },
            {
              hostId: 1,
              isGone: () => false,
              isCurrent: () => true,
              send: vi.fn(),
              watchRetirement: () => ({ signal: new AbortController().signal, dispose: vi.fn() })
            },
            request
          )
        )
      } catch (error) {
        // Electron's invoke rejection keeps the message only.
        throw new Error(error instanceof Error ? error.message : String(error))
      }
    },
    on: vi.fn(),
    removeListener: vi.fn(),
    send: vi.fn()
  }
  const onStartError = vi.fn()
  await expect(
    subscribeRuntimeEnvironmentFromPreload(ipc, request, {
      onResponse: vi.fn(),
      onStartError
    })
  ).rejects.toThrow('Please try again in a moment.')
  expect(onStartError).toHaveBeenCalledWith({
    code: 'remote_runtime_busy',
    message: 'Please try again in a moment.'
  })
})

it('delivers events to an immediate retry with the same callbacks while a sibling is subscribed', async () => {
  const events = new EventEmitter()
  const ipc = {
    invoke: vi
      .fn()
      .mockResolvedValueOnce({ subscriptionId: 'sibling', requestId: '1' })
      .mockResolvedValueOnce({ error: { code: 'remote_runtime_busy', message: 'Try again.' } })
      .mockResolvedValueOnce({ subscriptionId: 'stream', requestId: '2' }),
    on: events.on.bind(events),
    removeListener: events.removeListener.bind(events),
    send: vi.fn()
  }
  const request = { selector: 'host', method: 'terminal.multiplex', subscriptionId: 'stream' }
  await subscribeRuntimeEnvironmentFromPreload(
    ipc,
    { ...request, subscriptionId: 'sibling' },
    { onResponse: vi.fn() }
  )
  let retry: ReturnType<typeof subscribeRuntimeEnvironmentFromPreload> | undefined
  const callbacks = {
    onResponse: vi.fn(),
    onStartError: () => {
      retry = subscribeRuntimeEnvironmentFromPreload(ipc, request, callbacks)
    }
  }
  await expect(subscribeRuntimeEnvironmentFromPreload(ipc, request, callbacks)).rejects.toThrow(
    'Try again.'
  )
  await retry
  events.emit('runtimeEnvironments:subscriptionEvent', null, {
    subscriptionId: 'stream',
    type: 'response',
    response: { ok: true, result: 'ready' }
  })
  expect(callbacks.onResponse).toHaveBeenCalledWith({ ok: true, result: 'ready' })
})
