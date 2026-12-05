import { afterEach, expect, it, vi } from 'vitest'
import { stubRuntimeEnvironmentBridge } from '../../../rpc/testing/runtime-environment-bridge-fixture'
import { RemoteRuntimeTerminalMultiplexer } from './remote-runtime-terminal-multiplexer'

afterEach(() => vi.unstubAllGlobals())

it('rejects the terminal attachment with the startup code across the preload boundary', async () => {
  const subscribe: Window['api']['runtimeEnvironments']['subscribe'] = async (_args, callbacks) => {
    callbacks.onStartError?.({ code: 'remote_runtime_busy', message: 'Please try again shortly.' })
    throw new Error('Please try again shortly.')
  }
  stubRuntimeEnvironmentBridge({ subscribe })

  const multiplexer = new RemoteRuntimeTerminalMultiplexer('host', undefined, vi.fn())
  await expect(
    multiplexer.subscribeTerminal({
      terminal: 'term-1',
      client: { id: 'client-1', type: 'desktop' },
      callbacks: { onData: vi.fn(), onSnapshot: vi.fn() }
    })
  ).rejects.toMatchObject({ code: 'remote_runtime_busy', message: 'Please try again shortly.' })
})
