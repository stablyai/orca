import * as z from 'zod'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../src/shared/execution-host/execution-host'
import type { TerminalClientFocusTarget } from '../../../../src/shared/terminal/client-focus/terminal-client-focus-protocol'
import { sessionTabsListRead } from '../../session/tabs/mobile-session-tab-read-operations'
import type { HostClientAcquisition } from '../../transport/connection/host-client-acquisition-registry'
import type { RpcClientContextValue } from '../../transport/connection/rpc-client-context-contract'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import { scopeRpcClientToExecutionHost } from '../../worktree/execution-hosts/execution-host-scoped-rpc-client'
import type { MobileTerminalHostPlace } from './mobile-terminal-link-target'

// Stay under the server's 10s focus wait so mobile stops navigating before the CLI times out.
export const CLIENT_FOCUS_REQUEST_TIMEOUT_MS = 8_000
export const TERMINAL_LINK_OPEN_TIMEOUT_MS = 10_000
export const DEADLINE_EXCEEDED = Symbol('deadline-exceeded')

export type RpcClientPool = Pick<
  RpcClientContextValue,
  'acquire' | 'release' | 'getAllClients' | 'subscribeAllHosts' | 'subscribeHostState'
>

const tabEntrySchema = z.object({
  type: z.string(),
  id: z.string().min(1),
  terminal: z.string().nullable().optional(),
  parentTabId: z.string().optional(),
  leafId: z.string().optional()
})

const tabsSchema = z.object({
  tabs: z.array(tabEntrySchema)
})

export type MobileFocusTabEntry = z.infer<typeof tabEntrySchema>

/** Races a promise against a shared wall-clock deadline without leaking timers or late rejections. */
export async function raceWithDeadline<T>(
  promise: Promise<T>,
  deadline: number
): Promise<T | typeof DEADLINE_EXCEEDED> {
  const remainingMs = deadline - Date.now()
  if (remainingMs <= 0) {
    void promise.catch(() => {})
    return DEADLINE_EXCEEDED
  }
  let timer: ReturnType<typeof setTimeout> | null = null
  let timedOut = false
  const guarded = promise.catch((error) => {
    if (timedOut) {
      return DEADLINE_EXCEEDED
    }
    throw error
  })
  try {
    return await Promise.race([
      guarded,
      new Promise<typeof DEADLINE_EXCEEDED>((resolve) => {
        timer = setTimeout(() => {
          timedOut = true
          resolve(DEADLINE_EXCEEDED)
        }, remainingMs)
      })
    ])
  } finally {
    if (timer !== null) {
      clearTimeout(timer)
    }
  }
}

export function isRelayedPlace(place: MobileTerminalHostPlace): boolean {
  return Boolean(place.executionHost && place.executionHost !== LOCAL_EXECUTION_HOST_ID)
}

export function scopedClientForPlace(
  pairedClient: RpcClient,
  place: MobileTerminalHostPlace
): RpcClient {
  return place.executionHost && place.executionHost !== LOCAL_EXECUTION_HOST_ID
    ? scopeRpcClientToExecutionHost(pairedClient, place.executionHost)
    : pairedClient
}

export function sortPlacesConnectedFirst(
  places: readonly MobileTerminalHostPlace[],
  clientsByHostId: ReadonlyMap<string, RpcClient>
): MobileTerminalHostPlace[] {
  return [...places].sort((a, b) => {
    const aConnected = clientsByHostId.get(a.hostId)?.getState() === 'connected' ? 0 : 1
    const bConnected = clientsByHostId.get(b.hostId)?.getState() === 'connected' ? 0 : 1
    return aConnected - bConnected
  })
}

/** Pops the first currently connected route from `pending`, falling back to queue order. */
export function takeNextPendingPlace(
  pending: MobileTerminalHostPlace[],
  rpcClients: RpcClientPool,
  acquiredProbes: ReadonlyMap<string, { client: RpcClient }>,
  clientsByHostId: ReadonlyMap<string, RpcClient>
): { place: MobileTerminalHostPlace; liveClient: RpcClient | undefined } {
  const liveClients = new Map(
    rpcClients.getAllClients().map((entry) => [entry.hostId, entry.client])
  )
  for (const [hostId, probe] of acquiredProbes) {
    if (!liveClients.has(hostId)) {
      liveClients.set(hostId, probe.client)
    }
  }
  const connectedIndex = pending.findIndex(
    (candidate) => liveClients.get(candidate.hostId)?.getState() === 'connected'
  )
  const place = connectedIndex !== -1 ? pending.splice(connectedIndex, 1)[0]! : pending.shift()!
  return { place, liveClient: liveClients.get(place.hostId) ?? clientsByHostId.get(place.hostId) }
}

/** Reserves connection time for later distinct hosts while giving a single-host target the full deadline. */
export function computeRouteConnectDeadline(args: {
  now: number
  deadline: number
  remainingPlaces: readonly MobileTerminalHostPlace[]
}): number {
  const remainingMs = Math.max(0, args.deadline - args.now)
  const distinctHosts = new Set(args.remainingPlaces.map((place) => place.hostId)).size
  if (distinctHosts <= 1) {
    return args.deadline
  }
  return args.now + Math.floor(remainingMs / distinctHosts)
}

/** Reserves RPC time for remaining alternate routes while giving the final route the full remaining deadline. */
export function computeRouteRpcDeadline(args: {
  now: number
  deadline: number
  remainingRouteCount: number
}): number {
  const remainingMs = Math.max(0, args.deadline - args.now)
  if (args.remainingRouteCount <= 1 || remainingMs <= 1) {
    return args.deadline
  }
  return Math.min(
    args.deadline,
    args.now + Math.max(1, Math.floor(remainingMs / args.remainingRouteCount))
  )
}

/** Bounds awaiting late relay reads so enough budget stays reserved to validate the pane and navigate. */
export function computePendingRelayWaitDeadline(now: number, deadline: number): number {
  const remainingMs = Math.max(0, deadline - now)
  if (remainingMs <= 1) {
    return now
  }
  const reserveMs = Math.min(1_500, Math.floor(remainingMs * 0.25))
  return Math.min(deadline, now + Math.max(1, remainingMs - reserveMs))
}

/** Acquires a paired host client when absent/disconnected, waits until connected or deadline, and returns a release hook. */
export async function acquireConnectedHostClient(
  rpcClients: RpcClientPool,
  hostId: string,
  isCurrent: () => boolean,
  deadline: number,
  existingClient?: RpcClient,
  options?: {
    alternateHostIds?: readonly string[]
    onYieldToAlternate?: () => void
    subscribeInterrupt?: (onInterrupt: () => void) => () => void
    shouldInterrupt?: () => boolean
  }
): Promise<{ client: RpcClient; release: () => void } | null> {
  if (existingClient && existingClient.getState() === 'connected') {
    return { client: existingClient, release: () => {} }
  }
  const acquisition: HostClientAcquisition = {}
  let released = false
  const release = (): void => {
    if (released) {
      return
    }
    released = true
    rpcClients.release(hostId, acquisition)
  }
  const findConnectedClient = (): RpcClient | null => {
    const match = rpcClients.getAllClients().find((entry) => entry.hostId === hostId)?.client
    return match && match.getState() === 'connected' ? match : null
  }
  const acquired = rpcClients.acquire(hostId, acquisition)
  if (acquired && acquired.getState() === 'connected') {
    return { client: acquired, release }
  }
  const alreadyConnected = findConnectedClient()
  if (alreadyConnected) {
    return { client: alreadyConnected, release }
  }
  if (deadline - Date.now() <= 0 || !isCurrent()) {
    release()
    return null
  }
  const alternates = (options?.alternateHostIds ?? []).filter((id) => id !== hostId)
  const hasConnectedAlternate = (): boolean => {
    if (alternates.length === 0) {
      return false
    }
    const all = rpcClients.getAllClients()
    return alternates.some(
      (altId) => all.find((entry) => entry.hostId === altId)?.client.getState() === 'connected'
    )
  }
  const connected = await new Promise<RpcClient | null>((resolve) => {
    let settled = false
    const finish = (client: RpcClient | null): void => {
      if (settled) {
        return
      }
      settled = true
      clearTimeout(timer)
      unsubAll()
      unsubState()
      unsubInterrupt()
      for (const unsub of unsubAlternates) {
        unsub()
      }
      resolve(client)
    }
    const check = (): void => {
      if (!isCurrent()) {
        finish(null)
        return
      }
      const client = findConnectedClient()
      if (client) {
        finish(client)
        return
      }
      if (hasConnectedAlternate() || options?.shouldInterrupt?.()) {
        options?.onYieldToAlternate?.()
        finish(null)
      }
    }
    const unsubAll = rpcClients.subscribeAllHosts(check)
    const unsubState = rpcClients.subscribeHostState(hostId, () => check())
    const unsubInterrupt = options?.subscribeInterrupt?.(check) ?? (() => {})
    const unsubAlternates = alternates.map((altId) =>
      rpcClients.subscribeHostState(altId, () => check())
    )
    const timer = setTimeout(() => finish(null), Math.max(0, deadline - Date.now()))
    check()
  })
  if (!connected || !isCurrent()) {
    release()
    return null
  }
  return { client: connected, release }
}

/** Matches a focus target to a paneKey: exact handle when supplied, otherwise coordinate-based tab/leaf fallback. */
export function resolvePaneKeyFromFocusTabs(
  tabs: readonly MobileFocusTabEntry[],
  target: Pick<TerminalClientFocusTarget, 'tabId'> &
    Partial<Pick<TerminalClientFocusTarget, 'handle' | 'leafId'>>
): string | undefined {
  const terminalTabs = tabs.filter((tab) => tab.type === 'terminal')
  const requestedHandle = target.handle?.trim()
  if (requestedHandle) {
    const byHandle = terminalTabs.find(
      (tab) => tab.terminal === requestedHandle && Boolean(tab.leafId)
    )
    return byHandle?.leafId
      ? `${byHandle.parentTabId ?? byHandle.id}:${byHandle.leafId}`
      : undefined
  }
  const inParentTab = terminalTabs.filter((tab) => (tab.parentTabId ?? tab.id) === target.tabId)
  const matched = target.leafId
    ? inParentTab.find((tab) => tab.leafId === target.leafId)
    : inParentTab[0]
  return matched?.leafId ? `${matched.parentTabId ?? matched.id}:${matched.leafId}` : undefined
}

export async function resolvePaneKeyForFocusTarget(
  client: RpcClient,
  target: TerminalClientFocusTarget,
  deadline?: number,
  options?: { requireInventoryCheck?: boolean }
): Promise<string | undefined> {
  if (client.getState() !== 'connected') {
    return undefined
  }
  if (deadline !== undefined && Date.now() >= deadline) {
    return undefined
  }
  if (target.leafId && !options?.requireInventoryCheck) {
    return `${target.tabId}:${target.leafId}`
  }
  const remainingMs = deadline !== undefined ? deadline - Date.now() : 4_000
  if (remainingMs <= 0) {
    return undefined
  }
  try {
    const response = await sessionTabsListRead.request(
      client,
      { worktree: `id:${target.worktreeId}` },
      { timeoutMs: Math.min(4_000, remainingMs), failWhenDisconnected: true }
    )
    if (deadline !== undefined && Date.now() >= deadline) {
      return undefined
    }
    if (!response.ok) {
      return undefined
    }
    const parsed = tabsSchema.safeParse(response.result)
    if (!parsed.success) {
      return undefined
    }
    return resolvePaneKeyFromFocusTabs(parsed.data.tabs, target)
  } catch {
    return undefined
  }
}
