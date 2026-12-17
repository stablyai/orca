import type { RemoteTerminalTransportCloseEvent } from './remote-terminal-stream-contracts'
import { getRemoteRuntimePtyOwner } from '../identity/remote-runtime-pty-owner'

const LIVE_TAIL_SUBSCRIPTION_TIMEOUT_MS = 10_000

// Remote-only transport stays out of the boot bundle; local PTYs never load it.
const loadMultiplexerRegistry = () =>
  import('./registry/remote-runtime-terminal-multiplexer-registry')

export type RuntimeTerminalDataSubscriptionOptions = {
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

  let resolveLiveTail: (() => void) | null = null
  let rejectLiveTail: ((error: Error) => void) | null = null
  const liveTailReady = options?.startAtLiveTail
    ? new Promise<void>((resolve, reject) => {
        resolveLiveTail = resolve
        rejectLiveTail = reject
      })
    : null
  const rejectPendingLiveTail = (message: string): void => {
    rejectLiveTail?.(new Error(message))
    resolveLiveTail = null
    rejectLiveTail = null
  }

  const { getRemoteRuntimeTerminalMultiplexer } = await loadMultiplexerRegistry()
  const stream = await getRemoteRuntimeTerminalMultiplexer(target.environmentId).subscribeTerminal({
    terminal,
    client: { id: clientId, type: 'desktop' },
    callbacks: {
      onData: (data) => watcher(data),
      onSnapshot: (data, meta) => {
        options?.onSnapshot?.(data, meta)
        if (!options?.startAtLiveTail) {
          if (!options?.onSnapshot) {
            watcher(data)
          }
        }
      },
      onSubscribed: () => {
        resolveLiveTail?.()
        resolveLiveTail = null
        rejectLiveTail = null
      },
      onEnd: () => {
        rejectPendingLiveTail('Remote terminal ended before live output was ready.')
        options?.onEnd?.()
      },
      onError: (message) => {
        rejectPendingLiveTail(message)
        options?.onError?.(message)
      },
      onTransportClose: (event) => {
        rejectPendingLiveTail('Remote terminal closed before live output was ready.')
        options?.onTransportClose?.(event)
      }
    }
  })

  if (liveTailReady) {
    let timeout: ReturnType<typeof setTimeout> | null = setTimeout(
      () => rejectPendingLiveTail('Timed out waiting for remote terminal live output.'),
      LIVE_TAIL_SUBSCRIPTION_TIMEOUT_MS
    )
    try {
      // Arm outcome observers before commands and exclude historical snapshots, including SSH.
      await liveTailReady
    } catch (error) {
      stream.close()
      throw error
    } finally {
      if (timeout !== null) {
        clearTimeout(timeout)
        timeout = null
      }
    }
  }

  return () => stream.close()
}
