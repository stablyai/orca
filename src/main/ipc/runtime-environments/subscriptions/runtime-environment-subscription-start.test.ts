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
