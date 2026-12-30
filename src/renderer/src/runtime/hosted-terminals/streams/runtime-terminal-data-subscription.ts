import { loadChunkWithRetry } from '@/app-shell/startup/lazy-with-retry'
import {
  throwIfSignalAborted,
  waitForPromiseWithSignal
} from '../../../../../shared/concurrency/abort-signal-reason'
import {
  captureRuntimeTargetPairing,
  type RuntimeTargetPairing
} from '../../rpc/environment-revisions/runtime-target-pairing'
import type { RemoteTerminalTransportCloseEvent } from './remote-terminal-stream-contracts'
import { getRemoteRuntimePtyOwner } from '../identity/remote-runtime-pty-owner'

const LIVE_TAIL_SUBSCRIPTION_TIMEOUT_MS = 10_000

export type RemotePtyOwner = RuntimeTargetPairing<{
  kind: 'environment'
  environmentId: string
}> & {
  terminal: string
}

/** Keep the same registration from the first observation through the last input byte. */
export function captureRemotePtyOwner(
  ptyId: string,
  assertOperationCurrent?: () => void
): RemotePtyOwner | undefined {
  const owner = getRemoteRuntimePtyOwner(ptyId)
  return owner
    ? {
        terminal: owner.terminal,
        ...captureRuntimeTargetPairing(owner.target, undefined, assertOperationCurrent)
      }
    : undefined
}

export type RuntimeTerminalDataSubscriptionOptions = {
  owner?: RemotePtyOwner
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
  const owner = options?.owner ?? captureRemotePtyOwner(ptyId)
  if (!owner) {
    throw new Error('Missing remote terminal owner.')
  }
  const { target, terminal, assertCurrent } = owner

  const signal = options?.signal
  throwIfSignalAborted(signal)
  assertCurrent()
  const { getRemoteRuntimeTerminalMultiplexer } = await waitForPromiseWithSignal(
    loadChunkWithRetry(() => import('./registry/remote-runtime-terminal-multiplexer-registry'), {
      reloadKey: 'remote-terminal-observer',
      canRecover: () => false
    }),
    signal
  )
  throwIfSignalAborted(signal)
  assertCurrent()

  // A close can arrive before subscribeTerminal returns the stream to await.
  let settleLiveTail: (() => void) | undefined
  const liveTailReady = options?.startAtLiveTail
    ? new Promise<void>((resolve) => {
        settleLiveTail = resolve
      })
    : null
  let liveTailFailure: Error | undefined
  const rejectPendingLiveTail = (message: string): void => {
    liveTailFailure ??= new Error(message)
    settleLiveTail?.()
  }
  let ended = false
  function detachAbort(): void {
    ended = true
    signal?.removeEventListener('abort', close)
  }

  const stream = await getRemoteRuntimeTerminalMultiplexer(target.environmentId).subscribeTerminal({
    terminal,
    signal,
    beforeSubscribe: assertCurrent,
    client: { id: clientId, type: 'desktop' },
    callbacks: {
      onData: (data, meta) => {
        if (!signal?.aborted) {
          // These watchers draw nothing, so they read what the program really sent.
          watcher(meta?.coveredOutput ?? data)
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
        await waitForPromiseWithSignal(liveTailReady, signal)
        // SnapshotEnd and disconnect can arrive in the same turn.
        if (liveTailFailure) {
          throw liveTailFailure
        }
      } finally {
        clearTimeout(timeout)
      }
    }
    throwIfSignalAborted(signal)
    assertCurrent()
  } catch (error) {
    close()
    throw error
  }
  return close
}
