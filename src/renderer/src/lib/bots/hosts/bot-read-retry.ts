import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '#shared/execution-host/execution-host'
import { createPairedHostReadLimiter } from '#shared/bots/hosts/paired-host-read-limiter'
import { isPairingRefusedError, RuntimeRpcCallError } from '@/runtime/rpc/calls/runtime-rpc-result'
import { documentHidden, onBotDocumentVisibilityChange } from './bot-visibility-listener'
import { readBotHostState } from '../../bot-catalog-snapshot'

// Stalled trees must not block other hosts' lists, and retries must leave list slots for people.
const treesByHost = new Map<ExecutionHostId, ReturnType<typeof createPairedHostReadLimiter>>()
const retries = {
  list: createPairedHostReadLimiter(2),
  tree: createPairedHostReadLimiter(2),
  items: createPairedHostReadLimiter(2)
}

// Bound the number of retries, even when the server stays connected but keeps failing.
const RETRY_DELAYS_MS = [2_000, 4_000, 8_000, 16_000, 30_000]

export function createBotReadRetry(hostId: ExecutionHostId, kind: keyof typeof retries) {
  let pending: AbortController | undefined
  let attempt = 0
  let cancel: (() => void) | undefined
  function reset(restart = true): void {
    pending?.abort()
    pending = undefined
    cancel?.()
    cancel = undefined
    if (restart) {
      attempt = 0
    }
  }
  function schedule(
    error: unknown,
    read: (ready: () => boolean, signal: AbortSignal) => Promise<void> | undefined
  ): void {
    const delay = RETRY_DELAYS_MS[attempt]
    if (
      cancel ||
      delay === undefined ||
      (kind === 'list' && hostId === LOCAL_EXECUTION_HOST_ID) ||
      readBotHostState(hostId) !== 'live' ||
      (error instanceof RuntimeRpcCallError &&
        ['method_not_found', 'runtime_environment_changed', 'forbidden', 'bot_not_found'].includes(
          error.code
        )) ||
      isPairingRefusedError(error)
    ) {
      return
    }
    attempt++
    pending ??= new AbortController()
    const { signal } = pending
    const wanted = () => !signal.aborted
    // A list can also wait behind foreground reads. Check again at the actual send.
    const ready = (): boolean => {
      if (!wanted() || readBotHostState(hostId) !== 'live') {
        return false
      }
      if (documentHidden()) {
        cancel ??= onBotDocumentVisibilityChange(enqueue)
        return false
      }
      return true
    }
    function enqueue(): void {
      cancel?.()
      const run = () =>
        retries[kind].run(
          async () => {
            cancel = undefined
            if (ready()) {
              await read(ready, signal)
            }
          },
          { wanted }
        )
      if (kind !== 'tree') {
        void run()
        return
      }
      // Only two trees per host compete for the shared slots, so other hosts get a turn.
      const trees = treesByHost.get(hostId) ?? createPairedHostReadLimiter(2)
      treesByHost.set(hostId, trees)
      void trees.run(run, { wanted }).finally(() => {
        if (!trees.active() && treesByHost.get(hostId) === trees) {
          treesByHost.delete(hostId)
        }
      })
    }
    const timer = setTimeout(enqueue, delay)
    cancel = () => clearTimeout(timer)
  }
  return { reset, schedule }
}
