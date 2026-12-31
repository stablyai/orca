import { useCallback, useEffect, useRef, useState } from 'react'
import type { ExecutionHostId } from '../../../../src/shared/execution-host/execution-host'
import { CALM_STATUS_REVEAL_DELAY_MS } from '../../../../src/shared/remote-runtime/connection-status/calm-status-reveal'
import type {
  ThreadChangeRefusal,
  ThreadsChangeResult
} from '../../../../src/shared/threads/thread-wire'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import { waitForRpcClientReconnected } from '../../transport/rpc/rpc-client-reconnect-wait'
import { scopeRpcClientToExecutionHost } from '../../worktree/execution-hosts/execution-host-scoped-rpc-client'
import { threadRowKey } from '../agent-list-rows'
import type { PendingThread, ThreadAddress } from './row-thread'
import { threadChangeWrite } from './thread-operations'

export type ThreadChange =
  | { action: 'done' | 'reopen' | 'wake' | 'delete' }
  | { action: 'snooze'; until: number }
  | { action: 'undo'; expect: string; before: PendingThread }

export type ThreadChangeOutcome =
  | { ok: true; result: ThreadsChangeResult }
  | { ok: false; refusal: ThreadChangeRefusal | null }

const REFUSALS: readonly ThreadChangeRefusal[] = [
  'thread_running',
  'thread_changed',
  'thread_missing',
  'thread_close_failed'
]

function shownAs(change: ThreadChange): PendingThread {
  switch (change.action) {
    case 'done':
      return { state: 'done', doneAt: Date.now() }
    case 'snooze':
      return { state: 'snoozed', until: change.until }
    case 'reopen':
    case 'wake':
      return { state: 'open' }
    case 'delete':
      return 'deleted'
    case 'undo':
      return change.before
  }
}

function requestOf(id: string, change: ThreadChange) {
  const { action } = change
  if (action === 'snooze') {
    // A length, not a time: the two clocks can differ.
    return { id, action, forMs: Math.max(1, Math.round(change.until - Date.now())) }
  }
  return action === 'undo' ? { id, action, expect: change.expect } : { id, action }
}

/** Changes a thread on its computer, showing the change until that computer's next list carries it. */
export function useThreadWrites(
  clients: readonly { hostId: string; client: RpcClient }[],
  refetchThreads: (hostId: string, executionHost?: ExecutionHostId) => Promise<void>
) {
  const [pending, setPending] = useState<Readonly<Record<string, PendingThread>>>({})
  // The newest change of each thread: an older one's answer leaves its guess alone.
  const latest = useRef(new Map<string, ThreadChange>())
  const clientsRef = useRef(clients)
  useEffect(() => {
    clientsRef.current = clients
  }, [clients])
  const change = useCallback(
    async (thread: ThreadAddress, next: ThreadChange): Promise<ThreadChangeOutcome> => {
      const { hostId, executionHost, id } = thread
      const key = threadRowKey(hostId, executionHost, id)
      latest.current.set(key, next)
      setPending((now) => ({ ...now, [key]: shownAs(next) }))
      try {
        const client = clientsRef.current.find((entry) => entry.hostId === hostId)?.client
        // Its rows look connected for this long, so a change made then waits for the connection too.
        if (!client || !(await waitForRpcClientReconnected(client, CALM_STATUS_REVEAL_DELAY_MS))) {
          return { ok: false, refusal: null }
        }
        const target = executionHost ? scopeRpcClientToExecutionHost(client, executionHost) : client
        const reply = await threadChangeWrite.request(target, requestOf(id, next), {
          failWhenDisconnected: true
        })
        return { ok: true, result: threadChangeWrite.interpret(reply) }
      } catch (error) {
        const message = error instanceof Error ? error.message : ''
        return { ok: false, refusal: REFUSALS.find((code) => message.includes(code)) ?? null }
      } finally {
        // Not awaited by the caller: Undo is offered at once, while the guess holds until the lists agree.
        void refetchThreads(hostId, executionHost).finally(() => {
          if (latest.current.get(key) === next) {
            latest.current.delete(key)
            setPending(({ [key]: _settled, ...rest }) => rest)
          }
        })
      }
    },
    [refetchThreads]
  )
  // None while nothing is on its way, so the lists look nothing up.
  return { pendingThreads: Object.keys(pending).length > 0 ? pending : undefined, change }
}
