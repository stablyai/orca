import { afterEach, expect, it, vi } from 'vitest'
import type { RuntimeRpcResponse } from '../../../../../shared/remote-runtime/rpc/runtime-rpc-envelope'
import { onGitHubSavedFiltersChanged } from '@/lib/github-saved-filters-changed'
import { tagRuntimeSubscriptionReplayResponse } from '../../../../../shared/remote-runtime/rpc/runtime-subscription-replay'
import { subscribeRuntimeClientEvents } from './runtime-client-events'

const streams = vi.hoisted(
  (): { onResponse: (response: RuntimeRpcResponse<unknown>) => void }[] => []
)
vi.mock('../environment-revisions/runtime-environment-pairing-refresh', () => ({
  subscribeRuntimeEnvironment: async (
    _args: unknown,
    callbacks: { onResponse: (response: RuntimeRpcResponse<unknown>) => void }
  ) => {
    streams.push(callbacks)
    return { unsubscribe: () => {} }
  }
}))

afterEach(() => {
  streams.length = 0
  vi.unstubAllGlobals()
})

it('forwards only saved filter changes with their source host', async () => {
  const notify = vi.fn()
  const stop = onGitHubSavedFiltersChanged(notify)
  try {
    await subscribeRuntimeClientEvents('host', vi.fn())
    for (const key of ['machineName', 'githubSavedFilters']) {
      streams[0]!.onResponse({
        id: 'runtime.clientEvents.subscribe',
        ok: true,
        result: { type: 'settingsChanged', keys: [key] },
        _meta: { runtimeId: 'host' }
      })
    }
    expect(notify).toHaveBeenCalledExactlyOnceWith('host')
  } finally {
    stop()
  }
})

it('asks for the host filter list again after the stream reconnects', async () => {
  // A filter change while the stream was down sent no settingsChanged event.
  vi.stubGlobal('window', new EventTarget())
  const notify = vi.fn()
  const stop = onGitHubSavedFiltersChanged(notify)
  try {
    await subscribeRuntimeClientEvents('host', vi.fn())
    streams[0]!.onResponse(
      tagRuntimeSubscriptionReplayResponse({
        id: 'runtime.clientEvents.subscribe',
        ok: true as const,
        result: { type: 'ready' },
        _meta: { runtimeId: 'host' }
      })
    )
    expect(notify).toHaveBeenCalledExactlyOnceWith('host')
  } finally {
    stop()
  }
})
