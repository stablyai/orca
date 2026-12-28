// A client-event stream's `ready` is the host admitting it; a refusal is an ok:false response, never
// a `ready`. Callers that read the host once it is admitted rely on the difference.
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

it('tells the caller the stream was admitted on its ready, never on a refusal', async () => {
  // A ready also tells this window's pages the host's settings may have moved.
  vi.stubGlobal('window', new EventTarget())
  const onReady = vi.fn()
  const onError = vi.fn()
  await subscribeRuntimeClientEvents('relayed-wsl:win:Ubuntu', vi.fn(), onError, undefined, {
    hostsBrowserPages: false,
    onReady
  })
  const [stream] = streams
  stream!.onResponse({
    id: 'runtime.clientEvents.subscribe',
    ok: false,
    error: { code: 'remote_runtime_unavailable', message: 'asleep' }
  })
  expect(onError).toHaveBeenCalledTimes(1)
  expect(onReady).not.toHaveBeenCalled()

  stream!.onResponse({
    id: 'runtime.clientEvents.subscribe',
    ok: true,
    result: { type: 'ready' },
    _meta: { runtimeId: 'wsl-runtime' }
  })
  expect(onReady).toHaveBeenCalledTimes(1)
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
