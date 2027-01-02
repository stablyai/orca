import type { HostedSshRouteReply } from '#shared/backend/backend-hosted-browser'
import { delayUnlessAborted } from '#shared/concurrency/abort-aware-delay'
import { waitForPromiseWithSignal } from '#shared/concurrency/abort-signal-reason'
import { RemoteRuntimeClientError } from '#shared/remote-runtime/remote-runtime-client-error'
import type { HostedSshBrowserRoute } from '../browser/routing/local-host-partitions/local-ssh-browser-route'
import {
  assertBrowserRouteProxyEndpoint,
  type BrowserRouteProxyEndpoint
} from '../browser/routing/sessions/browser-route-session-policy'
import { openHostedHandle, type HostedBrowserBackend } from './backend-hosted-browser'

function waitForBackendConnected(
  backend: HostedBrowserBackend,
  signal: AbortSignal,
  failError: () => Error
): Promise<void> {
  const { connected, unavailable } = backend.getConnectionState()
  return connected
    ? Promise.resolve()
    : unavailable || signal.aborted
      ? Promise.reject(failError())
      : new Promise((resolve, reject) => {
          const done = (error?: Error) => (
            off(),
            signal.removeEventListener('abort', onAbort),
            error ? reject(error) : resolve()
          )
          const onAbort = () => done(failError())
          const off = backend.onConnectionStateChanged((next) =>
            next.connected || next.unavailable
              ? done(next.connected ? undefined : failError())
              : undefined
          )
          signal.addEventListener('abort', onAbort, { once: true })
        })
}

export function hostedSshRoute(
  backend: HostedBrowserBackend,
  targetId: string,
  callbacks: { onEndpoint(endpoint: BrowserRouteProxyEndpoint): Promise<void>; onGone(): void }
): HostedSshBrowserRoute {
  let endpoint: BrowserRouteProxyEndpoint | undefined
  let opening: Promise<BrowserRouteProxyEndpoint> | undefined
  let handle: ReturnType<typeof openHostedHandle> | undefined
  let reopeningGeneration: number | undefined
  const status = { closed: false, gone: false, established: false, generation: 0 }
  const closing = new AbortController()
  const failError = () =>
    new Error(
      status.gone
        ? 'browser_local_route_target_invalid'
        : status.closed
          ? 'browser_local_route_closed'
          : 'browser_local_route_ssh_unavailable'
    )
  const conn = () => backend.getConnectionState()
  const closeQuietly = (stale?: ReturnType<typeof openHostedHandle>) =>
    stale?.live() ? void stale.close().catch(() => {}) : undefined
  const stop = () => ((status.closed = true), offConnection(), closing.abort())
  const superseded = () => new Error('Browser route superseded')
  const dropHandle = (closeStale: boolean) => {
    status.generation += 1
    const stale = handle
    handle = endpoint = opening = undefined
    closeQuietly(closeStale ? stale : undefined)
  }
  const reopenAfterRestart = async (attemptGen: number): Promise<void> => {
    if (reopeningGeneration === attemptGen) {
      return
    }
    reopeningGeneration = attemptGen
    try {
      for (const ms of [0, 200, 500, 1000, 2000]) {
        if (ms > 0) {
          await delayUnlessAborted(ms, closing.signal)
        }
        if (status.closed || status.generation !== attemptGen || endpoint || !conn().connected) {
          return
        }
        try {
          await start()
          return
        } catch {
          // Spaced retries for transient post-restart errors; stopped by close or next disconnect.
        }
      }
    } finally {
      reopeningGeneration = reopeningGeneration === attemptGen ? undefined : reopeningGeneration
    }
  }
  const offConnection = backend.onConnectionStateChanged(({ connected }) => {
    if (!status.closed && !connected) {
      dropHandle(true)
    } else if (!status.closed && status.established && !opening && !endpoint) {
      void reopenAfterRestart(status.generation)
    }
  })
  async function connect(): Promise<BrowserRouteProxyEndpoint> {
    if (status.closed) {
      throw failError()
    }
    const attempt = status.generation
    const owner = (handle ??= openHostedHandle(
      backend,
      () => {},
      () => handle === owner && dropHandle(false)
    ))
    const check = () => {
      if (status.closed || status.generation !== attempt || handle !== owner || !owner.live()) {
        closeQuietly(owner)
        throw superseded()
      }
    }
    const reply = await owner.call<HostedSshRouteReply>(
      { op: 'sshRoute', targetId },
      closing.signal
    )
    check()
    if ('gone' in reply) {
      status.gone = true
      stop()
      closeQuietly(owner)
      callbacks.onGone()
      throw failError()
    }
    assertBrowserRouteProxyEndpoint(reply)
    if (!reply.certificate) {
      throw new Error('Browser route has no certificate')
    }
    await callbacks.onEndpoint(reply)
    check()
    endpoint = reply
    status.established = true
    return reply
  }
  const start = (): Promise<BrowserRouteProxyEndpoint> => {
    if (endpoint && handle?.live() && conn().connected) {
      return Promise.resolve(endpoint)
    }
    const attempt = (opening ??= connect().finally(
      () => opening === attempt && (opening = undefined)
    ))
    return attempt
  }
  async function runWithRetry<T>(
    signal: AbortSignal | undefined,
    fn: (combined: AbortSignal) => Promise<T>
  ): Promise<T> {
    const combined = signal ? AbortSignal.any([closing.signal, signal]) : closing.signal
    const assertOpen = () => {
      if (status.closed || combined.aborted) {
        throw failError()
      }
    }
    for (let sameGen = 0; ;) {
      assertOpen()
      if (!conn().connected) {
        await waitForBackendConnected(backend, combined, failError)
      }
      const before = status.generation
      try {
        return await fn(combined)
      } catch (error) {
        assertOpen()
        const state = conn()
        const retryable =
          !state.connected ||
          (error instanceof Error &&
            (error.message === 'Browser route superseded' ||
              (error instanceof RemoteRuntimeClientError &&
                error.code === 'remote_runtime_unavailable')))
        const moved = !state.connected || status.generation !== before
        if (retryable && !state.unavailable && (moved || ++sameGen <= 2)) {
          sameGen = moved ? 0 : sameGen
          continue
        }
        throw error
      }
    }
  }
  return {
    listen: (signal?: AbortSignal) =>
      runWithRetry(signal, (combined) => waitForPromiseWithSignal(start(), combined)),
    async probeForwarding(signal?: AbortSignal) {
      try {
        return await runWithRetry(signal, async (combined) => {
          await waitForPromiseWithSignal(start(), combined)
          if (!handle?.live()) {
            throw superseded()
          }
          const r = await handle.call<unknown>({ op: 'probe' }, combined)
          return r === 'ok' || r === 'forwarding-blocked' || r === 'ssh-unavailable'
            ? r
            : 'ssh-unavailable'
        })
      } catch (error) {
        if (error instanceof Error && error.message === 'browser_local_route_target_invalid') {
          throw error
        }
        return 'ssh-unavailable'
      }
    },
    async close() {
      if (status.closed) {
        return
      }
      stop()
      const current = handle
      handle = endpoint = opening = undefined
      await current?.close().catch((e) => console.warn('[browser] Failed to close SSH route', e))
    }
  }
}
