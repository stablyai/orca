import { useEffect, useLayoutEffect, useMemo, useRef } from 'react'
import { durableDraftRowKey, holdsSharedDraftRow } from '../drafts/durable-draft-rows'
import { homeComputerStore } from './home-computer-store'
import {
  sendLeftQueuedMessages,
  type LeftChatWorkspace
} from '../session/native-chat/composer/delivery/left-queued-messages'
import type { ConnectionState } from '../transport/connection/connection-state'
import type { RpcClient } from '../transport/rpc/rpc-client-contract'
import type { HostWorktreeInfo } from '../worktree/catalog/home-worktree-info'

// The screen over Home may be the very chat, which sends its own queue first.
const COVERED_WAIT_MS = 10_000
// Bounded backoff retries when a connected host hits a transient failure draining left queued messages.
const RETRY_DELAYS_MS = [2_000, 5_000, 15_000] as const

type HostClient = { hostId: string; client: RpcClient; state: ConnectionState }

function chatWorkspaces(info: HostWorktreeInfo | undefined): LeftChatWorkspace[] {
  const entries = info?.agents ?? info?.lastSeenAgents ?? []
  return [
    ...new Map(
      entries.map(({ bot, executionHost, worktreeId }): [string, LeftChatWorkspace] => [
        `${worktreeId}\0${executionHost?.id ?? ''}`,
        { worktreeId, executionHost: executionHost?.id, botChat: bot !== undefined }
      ])
    )
  ]
    .sort(([a], [b]) => (a < b ? -1 : 1))
    .map(([, workspace]) => workspace)
}

/** Home outlives every chat page, so a message queued in a chat that was left goes from here once its computer is back. */
export function useLeftQueuedMessages(args: {
  allClients: readonly HostClient[]
  hostLastConnected: Readonly<Record<string, number | null>>
  worktreeInfo: Readonly<Record<string, HostWorktreeInfo>>
  focused: boolean
}): void {
  const { allClients, focused, hostLastConnected, worktreeInfo } = args
  const connected = useMemo(
    () =>
      allClients.flatMap(({ client, hostId, state }) =>
        state === 'connected'
          ? [{ hostId, client, workspaces: chatWorkspaces(worktreeInfo[hostId]) }]
          : []
      ),
    [allClients, worktreeInfo]
  )
  const latest = useRef({ connected, focused })
  useLayoutEffect(() => {
    latest.current = { connected, focused }
  }, [connected, focused])
  const sent = useRef(new Set<string>())
  const running = useRef(Promise.resolve())
  // A list read again usually names the same chats; only a new one, or a new connection, has something to send.
  const due = useMemo(
    () =>
      JSON.stringify(
        connected.map(({ hostId, workspaces }) => [hostId, hostLastConnected[hostId], workspaces])
      ),
    [connected, hostLastConnected]
  )
  useEffect(() => {
    let cancelled = false
    const retryTimers = new Map<string, ReturnType<typeof setTimeout>>()
    const clearRetryTimer = (hostId: string): void => {
      const existing = retryTimers.get(hostId)
      if (existing !== undefined) {
        clearTimeout(existing)
        retryTimers.delete(hostId)
      }
    }
    const drainHost = async (hostId: string, attempt: number): Promise<void> => {
      if (cancelled) {
        return
      }
      const entry = latest.current.connected.find((host) => host.hostId === hostId)
      if (!entry || entry.workspaces.length === 0) {
        return
      }
      const store = homeComputerStore(hostId)
      if (!store) {
        return
      }
      let needsRetry = false
      try {
        needsRetry = await sendLeftQueuedMessages({
          client: entry.client,
          store,
          workspaces: entry.workspaces,
          sent: sent.current,
          mayTidy: (worktreeId) =>
            latest.current.focused &&
            !holdsSharedDraftRow(durableDraftRowKey(hostId, 'chat', worktreeId, ''))
        })
      } catch (error: unknown) {
        console.warn('[home] could not read queued messages', error)
        needsRetry = true
      }
      if (cancelled || !needsRetry) {
        return
      }
      const delay = RETRY_DELAYS_MS[attempt]
      if (delay === undefined) {
        return
      }
      if (!latest.current.connected.some((host) => host.hostId === hostId)) {
        return
      }
      clearRetryTimer(hostId)
      retryTimers.set(
        hostId,
        setTimeout(() => {
          retryTimers.delete(hostId)
          if (cancelled) {
            return
          }
          running.current = running.current.then(() => drainHost(hostId, attempt + 1))
        }, delay)
      )
    }
    const send = async (): Promise<void> => {
      for (const { hostId } of latest.current.connected) {
        await drainHost(hostId, 0)
      }
    }
    const timer = setTimeout(
      () => {
        running.current = running.current
          .then(send)
          .catch((error: unknown) => console.warn('[home] could not read queued messages', error))
      },
      focused ? 0 : COVERED_WAIT_MS
    )
    return () => {
      cancelled = true
      clearTimeout(timer)
      for (const retryTimer of retryTimers.values()) {
        clearTimeout(retryTimer)
      }
      retryTimers.clear()
    }
  }, [due, focused])
}
