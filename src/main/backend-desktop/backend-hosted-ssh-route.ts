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
  if (connected) {
    return Promise.resolve()
  }
  if (unavailable || signal.aborted) {
    return Promise.reject(failError())
  }
  return new Promise((resolve, reject) => {
    const done = (error?: Error) => {
      off()
      signal.removeEventListener('abort', onAbort)
      if (error) {
        reject(error)
      } else {
        resolve()
      }
    }
    const onAbort = () => done(failError())
    const off = backend.onConnectionStateChanged((next) => {
      if (next.connected || next.unavailable) {
        done(next.connected ? undefined : failError())
      }
    })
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
  let closed = false
  let gone = false
  let established = false
  let generation = 0
  let reopeningGeneration: number | undefined
  const closing = new AbortController()
  const failError = () => {
    if (gone) {
      return new Error('browser_local_route_target_invalid')
    }
    return new Error(closed ? 'browser_local_route_closed' : 'browser_local_route_ssh_unavailable')
  }

  const dropHandle = (closeStale: boolean) => {
    generation += 1
    const stale = handle
    handle = undefined
    endpoint = undefined
    opening = undefined
    if (closeStale && stale?.live()) {
      void stale.close().catch(() => {})
    }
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
        if (
          closed ||
          generation !== attemptGen ||
          endpoint ||
          !backend.getConnectionState().connected
        ) {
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
      if (reopeningGeneration === attemptGen) {
        reopeningGeneration = undefined
      }
    }
  }

  const offConnection = backend.onConnectionStateChanged(({ connected }) => {
    if (!closed && !connected) {
      dropHandle(true)
    } else if (!closed && established && !opening && !endpoint) {
      void reopenAfterRestart(generation)
    }
  })

  async function connect(): Promise<BrowserRouteProxyEndpoint> {
    if (closed) {
      throw failError()
    }
    const attempt = generation
    handle ??= openHostedHandle(
      backend,
      () => {},
      () => {
        if (handle === owner) {
          dropHandle(false)
        }
      }
    )
    const owner = handle
    const check = () => {
      if (closed || generation !== attempt || handle !== owner || !owner.live()) {
        if (owner.live()) {
          void owner.close().catch(() => {})
        }
        throw new Error('Browser route superseded')
      }
    }
    const reply = await owner.call<HostedSshRouteReply>(
      { op: 'sshRoute', targetId },
      closing.signal
    )
    check()
    if ('gone' in reply) {
      gone = true
      closed = true
      offConnection()
      closing.abort()
      void owner.close().catch(() => {})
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
    established = true
    return reply
  }

  const start = () => {
    if (endpoint && handle?.live() && backend.getConnectionState().connected) {
      return Promise.resolve(endpoint)
    }
    if (!opening) {
      const attempt = connect().finally(() => {
        if (opening === attempt) {
          opening = undefined
        }
      })
      opening = attempt
    }
    return opening
  }

  async function runWithRetry<T>(
    signal: AbortSignal | undefined,
    fn: (combined: AbortSignal) => Promise<T>
  ): Promise<T> {
    const combined = signal ? AbortSignal.any([closing.signal, signal]) : closing.signal
    let retries = 0
    while (true) {
      if (closed || combined.aborted) {
        throw failError()
      }
      if (!backend.getConnectionState().connected) {
        await waitForBackendConnected(backend, combined, failError)
      }
      const before = generation
      try {
        return await fn(combined)
      } catch (error) {
        if (closed || combined.aborted) {
          throw failError()
        }
        const state = backend.getConnectionState()
        const retryable =
          !state.connected ||
          (error instanceof Error &&
            (error.message === 'Browser route superseded' ||
              (error instanceof RemoteRuntimeClientError &&
                error.code === 'remote_runtime_unavailable')))
        if (!retryable || state.unavailable) {
          throw error
        }
        if (!state.connected || generation !== before) {
          retries = 0
        } else if (retries < 2) {
          retries += 1
        } else {
          throw error
        }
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
            throw new Error('Browser route superseded')
          }
          const result = await handle.call<unknown>({ op: 'probe' }, combined)
          return result === 'ok' || result === 'forwarding-blocked' || result === 'ssh-unavailable'
            ? result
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
      if (closed) {
        return
      }
      closed = true
      offConnection()
      closing.abort()
      const current = handle
      handle = undefined
      endpoint = undefined
      opening = undefined
      await current?.close().catch((e) => console.warn('[browser] Failed to close SSH route', e))
    }
  }
}
