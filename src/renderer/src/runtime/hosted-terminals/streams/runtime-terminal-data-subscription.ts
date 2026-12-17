import { loadChunkWithRetry } from '@/app-shell/startup/lazy-with-retry'
import {
  throwIfSignalAborted,
  waitForPromiseWithSignal
} from '../../../../../shared/concurrency/abort-signal-reason'
import { captureRuntimeTargetPairing } from '../../rpc/environment-revisions/runtime-target-pairing'
import type { RemoteTerminalTransportCloseEvent } from './remote-terminal-stream-contracts'
import { getRemoteRuntimePtyOwner } from '../identity/remote-runtime-pty-owner'

const LIVE_TAIL_SUBSCRIPTION_TIMEOUT_MS = 10_000

export type RuntimeTerminalDataSubscriptionOptions = {
  signal?: AbortSignal
  startAtLiveTail?: boolean
  onSnapshot?: (data: string, meta?: { pendingEscapeTailAnsi?: string }) => void
  onEnd?: () => void
  onError?: (message: string) => void
  onTransportClose?: (event: RemoteTerminalTransportCloseEvent) => void
}

export async function subscribeToRuntimeTerminalData(
  ptyId: string,
  clientId: string,
  watcher: (data: string) => void,
  options?: RuntimeTerminalDataSubscriptionOptions
): Promise<() => void> {
  const owner = getRemoteRuntimePtyOwner(ptyId)
  if (!owner) {
    return () => {}
  }
  const { target, terminal } = owner

  const signal = options?.signal
  throwIfSignalAborted(signal)
  const pairing = captureRuntimeTargetPairing(target)
  pairing.assertCurrent()
  const { getRemoteRuntimeTerminalMultiplexer } = await waitForPromiseWithSignal(
    loadChunkWithRetry(() => import('./registry/remote-runtime-terminal-multiplexer-registry'), {
      reloadKey: 'remote-terminal-observer',
      canRecover: () => false
    }),
    signal
  )
  throwIfSignalAborted(signal)
  pairing.assertCurrent()

  // A close can arrive before subscribeTerminal returns the stream to await.
  let settleLiveTail: ((error?: Error) => void) | undefined
  const liveTailReady = options?.startAtLiveTail
    ? new Promise<Error | undefined>((resolve) => {
        settleLiveTail = resolve
      })
    : null
  const rejectPendingLiveTail = (message: string): void => {
    settleLiveTail?.(new Error(message))
  }
  let ended = false
  function detachAbort(): void {
    ended = true
    signal?.removeEventListener('abort', close)
  }

  const stream = await getRemoteRuntimeTerminalMultiplexer(target.environmentId).subscribeTerminal({
    terminal,
    signal,
    beforeSubscribe: pairing.assertCurrent,
    client: { id: clientId, type: 'desktop' },
    callbacks: {
      onData: (data) => {
        if (!signal?.aborted) {
          watcher(data)
        }
      },
      onSnapshot: (data, meta) => {
        if (signal?.aborted) {
          return
        }
        options?.onSnapshot?.(data, meta)
        if (!options?.startAtLiveTail && !options?.onSnapshot) {
          watcher(data)
        }
      },
      onSubscribed: () => {
        settleLiveTail?.()
      },
      onEnd: () => {
        detachAbort()
        rejectPendingLiveTail('Remote terminal ended before live output was ready.')
        options?.onEnd?.()
      },
      onError: (message) => {
        rejectPendingLiveTail(message)
        options?.onError?.(message)
      },
      onTransportClose: (event) => {
        detachAbort()
        rejectPendingLiveTail('Remote terminal closed before live output was ready.')
        options?.onTransportClose?.(event)
      }
    }
  })

  function close(): void {
    if (!ended) {
      detachAbort()
      stream.close()
    }
  }
  if (!ended) {
    signal?.addEventListener('abort', close, { once: true })
  }
  try {
    throwIfSignalAborted(signal)
    if (liveTailReady) {
      const timeout = setTimeout(
        () => rejectPendingLiveTail('Timed out waiting for remote terminal live output.'),
        LIVE_TAIL_SUBSCRIPTION_TIMEOUT_MS
      )
      try {
        // Arm outcome observers before commands and exclude historical snapshots, including SSH.
        const error = await waitForPromiseWithSignal(liveTailReady, signal)
        if (error) {
          throw error
        }
      } finally {
        clearTimeout(timeout)
      }
    }
    throwIfSignalAborted(signal)
    pairing.assertCurrent()
  } catch (error) {
    close()
    throw error
  }
  return close
}
