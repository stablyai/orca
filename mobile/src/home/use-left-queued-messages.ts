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
// Bounded backoff for transient failures only; idle and permanently refused queues never poll.
const LEFT_QUEUE_RETRY_DELAYS_MS = [2_000, 4_000, 8_000, 16_000, 30_000] as const

type HostClient = { hostId: string; client: RpcClient; state: ConnectionState }
type ConnectedHost = {
  hostId: string
  client: RpcClient
  workspaces: LeftChatWorkspace[]
}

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

/** Schedules one drain and retries only hosts that hit a transient failure, with bounded backoff. */
export function startLeftQueuedMessagesDrain(args: {
  getLatest: () => { connected: readonly ConnectedHost[]; focused: boolean }
  sent: Set<string>
  running: { current: Promise<void> }
  initialDelayMs: number
  drainHost?: typeof sendLeftQueuedMessages
  getStore?: (hostId: string) => ReturnType<typeof homeComputerStore>
  retryDelaysMs?: readonly number[]
}): () => void {
  const {
    drainHost = sendLeftQueuedMessages,
    getLatest,
    getStore = homeComputerStore,
    initialDelayMs,
    retryDelaysMs = LEFT_QUEUE_RETRY_DELAYS_MS,
    running,
    sent
  } = args
  const refused = new Set<string>()
  let cancelled = false
  let timer: ReturnType<typeof setTimeout> | null = null

  const schedule = (
    hostIds: ReadonlySet<string> | null,
    attempt: number,
    delayMs: number
  ): void => {
    if (cancelled) {
      return
    }
    timer = setTimeout(() => {
      timer = null
      running.current = running.current
        .then(async () => {
          if (cancelled) {
            return
          }
          const retryHostIds = new Set<string>()
          for (const { client, hostId, workspaces } of getLatest().connected) {
            if (cancelled) {
              return
            }
            if (hostIds && !hostIds.has(hostId)) {
              continue
            }
            const store = workspaces.length > 0 ? getStore(hostId) : null
            if (!store) {
              continue
            }
            try {
              const result = await drainHost({
                client,
                store,
                workspaces,
                sent,
                refused,
                mayTidy: (worktreeId) =>
                  getLatest().focused &&
                  !holdsSharedDraftRow(durableDraftRowKey(hostId, 'chat', worktreeId, ''))
              })
              if (result.retry) {
                retryHostIds.add(hostId)
              }
            } catch (error: unknown) {
              retryHostIds.add(hostId)
              console.warn('[home] could not read queued messages', error)
            }
          }
          if (!cancelled && retryHostIds.size > 0 && attempt < retryDelaysMs.length) {
            schedule(retryHostIds, attempt + 1, retryDelaysMs[attempt]!)
          }
        })
        .catch((error: unknown) => console.warn('[home] could not read queued messages', error))
    }, delayMs)
  }

  schedule(null, 0, initialDelayMs)

  return () => {
    cancelled = true
    if (timer !== null) {
      clearTimeout(timer)
      timer = null
    }
  }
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
  useEffect(
    () =>
      startLeftQueuedMessagesDrain({
        getLatest: () => latest.current,
        sent: sent.current,
        running,
        initialDelayMs: focused ? 0 : COVERED_WAIT_MS
      }),
    [due, focused]
  )
}
