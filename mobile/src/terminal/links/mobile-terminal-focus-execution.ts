import * as z from 'zod'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../src/shared/execution-host/execution-host'
import type { TerminalClientFocusTarget } from '../../../../src/shared/terminal/client-focus/terminal-client-focus-protocol'
import type { PendingMobileTerminalLink } from '../../components/markdown/links/markdown-terminal-link-handler'
import { openMobileAgentMessageTerminal } from '../../session/tabs/mobile-agent-message-terminal'
import { sessionTabsListRead } from '../../session/tabs/mobile-session-tab-read-operations'
import type { HostClientAcquisition } from '../../transport/connection/host-client-acquisition-registry'
import type { RpcClientContextValue } from '../../transport/connection/rpc-client-context-contract'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import { scopeRpcClientToExecutionHost } from '../../worktree/execution-hosts/execution-host-scoped-rpc-client'
import {
  resolveMobileClientFocusTargets,
  resolveMobileTerminalEnvironmentTargets,
  resolveOriginScopedMobileTerminalTargets,
  type MobileTerminalDirectHostCandidate,
  type MobileTerminalHostPlace,
  type MobileTerminalRelayedHostCandidate
} from './mobile-terminal-link-target'

const CLIENT_FOCUS_CONNECT_TIMEOUT_MS = 4_000
export const TERMINAL_LINK_OPEN_TIMEOUT_MS = 10_000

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

export type CollectedMobileHostCandidates = {
  directHosts: MobileTerminalDirectHostCandidate[]
  relayedHosts: MobileTerminalRelayedHostCandidate[]
  clientsByHostId: Map<string, RpcClient>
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

/** Acquires a paired host client when absent/disconnected, waits until connected or deadline, and returns a release hook. */
export async function acquireConnectedHostClient(
  rpcClients: Pick<
    RpcClientContextValue,
    'acquire' | 'release' | 'getAllClients' | 'subscribeAllHosts' | 'subscribeHostState'
  >,
  hostId: string,
  isCurrent: () => boolean,
  deadline: number,
  existingClient?: RpcClient,
  options?: {
    alternateHostIds?: readonly string[]
    onYieldToAlternate?: () => void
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
      if (hasConnectedAlternate()) {
        options?.onYieldToAlternate?.()
        finish(null)
      }
    }
    const unsubAll = rpcClients.subscribeAllHosts(check)
    const unsubState = rpcClients.subscribeHostState(hostId, () => check())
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

/** Matches a focus target to a paneKey: exact terminal handle first, then unambiguous parent tab fallback. */
export function resolvePaneKeyFromFocusTabs(
  tabs: readonly MobileFocusTabEntry[],
  target: Pick<TerminalClientFocusTarget, 'handle' | 'tabId'>
): string | undefined {
  const terminalTabs = tabs.filter((tab) => tab.type === 'terminal')
  const byHandle = target.handle
    ? terminalTabs.find((tab) => tab.terminal === target.handle)
    : undefined
  if (byHandle?.leafId) {
    return `${byHandle.parentTabId ?? byHandle.id}:${byHandle.leafId}`
  }
  const inParentTab = terminalTabs.filter((tab) => (tab.parentTabId ?? tab.id) === target.tabId)
  const fallback =
    inParentTab.length === 1 ? inParentTab[0] : !target.handle ? inParentTab[0] : undefined
  if (!fallback?.leafId) {
    return undefined
  }
  return `${fallback.parentTabId ?? fallback.id}:${fallback.leafId}`
}

export async function resolvePaneKeyForFocusTarget(
  client: RpcClient,
  target: TerminalClientFocusTarget
): Promise<string | undefined> {
  if (target.leafId) {
    return `${target.tabId}:${target.leafId}`
  }
  if (client.getState() !== 'connected') {
    return undefined
  }
  try {
    const response = await sessionTabsListRead.request(
      client,
      { worktree: `id:${target.worktreeId}` },
      { timeoutMs: 4000, failWhenDisconnected: true }
    )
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

export type MobileTerminalLinkExecutionResult =
  | { kind: 'navigated' }
  | { kind: 'stale' }
  | { kind: 'ambiguous'; environment: string }
  | { kind: 'missing'; environment: string }
  | { kind: 'unavailable' }

/** Opens a tapped `terminal:` link, resolving origin-scoped targets before relay discovery and reserving time for alternates. */
export async function executeMobileTerminalLink(args: {
  link: PendingMobileTerminalLink
  isCurrent: () => boolean
  rpcClients: Pick<
    RpcClientContextValue,
    'acquire' | 'release' | 'getAllClients' | 'subscribeAllHosts' | 'subscribeHostState'
  >
  collectCandidates: (
    allClients: readonly { hostId: string; client: RpcClient }[]
  ) => Promise<CollectedMobileHostCandidates>
  openTerminal?: typeof openMobileAgentMessageTerminal
  openTimeoutMs?: number
  navigateToPlace: (place: MobileTerminalHostPlace, worktreeId: string, paneKey?: string) => void
}): Promise<MobileTerminalLinkExecutionResult> {
  const { link, isCurrent, rpcClients, navigateToPlace } = args
  const originTargets = resolveOriginScopedMobileTerminalTargets(link.reference, link.origin)
  let targets: MobileTerminalHostPlace[]
  let clientsByHostId: Map<string, RpcClient>
  if (originTargets) {
    targets = originTargets
    clientsByHostId = new Map(
      rpcClients.getAllClients().map((entry) => [entry.hostId, entry.client])
    )
  } else {
    const collected = await args.collectCandidates(rpcClients.getAllClients())
    if (!isCurrent()) {
      return { kind: 'stale' }
    }
    const resolution = resolveMobileTerminalEnvironmentTargets(
      link.reference,
      link.origin,
      collected.directHosts,
      collected.relayedHosts
    )
    if (resolution.kind === 'ambiguous') {
      return { kind: 'ambiguous', environment: link.reference.environment ?? '' }
    }
    if (resolution.kind === 'missing') {
      return { kind: 'missing', environment: link.reference.environment ?? '' }
    }
    targets = resolution.targets
    clientsByHostId = collected.clientsByHostId
  }

  const openTerminal = args.openTerminal ?? openMobileAgentMessageTerminal
  const deadline = Date.now() + (args.openTimeoutMs ?? TERMINAL_LINK_OPEN_TIMEOUT_MS)
  const pending = sortPlacesConnectedFirst(targets, clientsByHostId)
  const yieldedPlaces = new Set<MobileTerminalHostPlace>()

  while (pending.length > 0) {
    if (!isCurrent()) {
      return { kind: 'stale' }
    }
    const liveClients = new Map(
      rpcClients.getAllClients().map((entry) => [entry.hostId, entry.client])
    )
    const connectedIndex = pending.findIndex(
      (candidate) => liveClients.get(candidate.hostId)?.getState() === 'connected'
    )
    const place = connectedIndex >= 0 ? pending.splice(connectedIndex, 1)[0]! : pending.shift()!
    const connectDeadline = computeRouteConnectDeadline({
      now: Date.now(),
      deadline,
      remainingPlaces: [place, ...pending]
    })
    const canYield = !yieldedPlaces.has(place)
    const alternateHostIds = canYield
      ? [
          ...new Set(
            pending.map((candidate) => candidate.hostId).filter((id) => id !== place.hostId)
          )
        ]
      : []
    let yieldedToAlternate = false
    const acquired = await acquireConnectedHostClient(
      rpcClients,
      place.hostId,
      isCurrent,
      connectDeadline,
      liveClients.get(place.hostId) ?? clientsByHostId.get(place.hostId),
      alternateHostIds.length > 0
        ? {
            alternateHostIds,
            onYieldToAlternate: () => {
              yieldedToAlternate = true
            }
          }
        : undefined
    )
    if (!isCurrent()) {
      acquired?.release()
      return { kind: 'stale' }
    }
    if (!acquired) {
      if (yieldedToAlternate && canYield) {
        yieldedPlaces.add(place)
        pending.push(place)
      }
      continue
    }
    try {
      const scopedClient = scopedClientForPlace(acquired.client, place)
      const opened = await openTerminal(scopedClient, link.reference.handle, isCurrent, deadline)
      if (!isCurrent()) {
        return { kind: 'stale' }
      }
      if (!('failure' in opened)) {
        navigateToPlace(place, opened.worktreeId, opened.paneKey)
        return { kind: 'navigated' }
      }
    } finally {
      acquired.release()
    }
  }
  return isCurrent() ? { kind: 'unavailable' } : { kind: 'stale' }
}

/** Handles incoming `terminalFocusRequested` without blocking origin-only requests on relay discovery. */
export async function executeMobileClientFocusRequest(args: {
  originHostId: string
  originClient: RpcClient
  target: TerminalClientFocusTarget
  rpcClients: Pick<
    RpcClientContextValue,
    'acquire' | 'release' | 'getAllClients' | 'subscribeAllHosts' | 'subscribeHostState'
  >
  collectCandidates: (
    allClients: readonly { hostId: string; client: RpcClient }[]
  ) => Promise<CollectedMobileHostCandidates>
  resolvePaneKey?: typeof resolvePaneKeyForFocusTarget
  navigateToPlace: (place: MobileTerminalHostPlace, worktreeId: string, paneKey?: string) => void
}): Promise<boolean> {
  const { originHostId, originClient, target, rpcClients, navigateToPlace } = args
  const hasRemoteSelector = Boolean(
    target.targetRuntimeId || target.environmentId || target.environmentName
  )
  let places: MobileTerminalHostPlace[]
  let clientsByHostId: Map<string, RpcClient>
  if (!hasRemoteSelector) {
    places = [{ hostId: originHostId }]
    clientsByHostId = new Map([[originHostId, originClient]])
  } else {
    const collected = await args.collectCandidates(rpcClients.getAllClients())
    places = sortPlacesConnectedFirst(
      resolveMobileClientFocusTargets(
        originHostId,
        target,
        collected.directHosts,
        collected.relayedHosts
      ),
      collected.clientsByHostId
    )
    clientsByHostId = collected.clientsByHostId
  }

  const resolvePane = args.resolvePaneKey ?? resolvePaneKeyForFocusTarget
  const totalDeadline = Date.now() + CLIENT_FOCUS_CONNECT_TIMEOUT_MS
  for (let index = 0; index < places.length; index++) {
    const place = places[index]!
    const connectDeadline = computeRouteConnectDeadline({
      now: Date.now(),
      deadline: totalDeadline,
      remainingPlaces: places.slice(index)
    })
    const acquired = await acquireConnectedHostClient(
      rpcClients,
      place.hostId,
      () => true,
      connectDeadline,
      clientsByHostId.get(place.hostId)
    )
    try {
      const scopedClient = acquired ? scopedClientForPlace(acquired.client, place) : null
      const paneKey = scopedClient
        ? await resolvePane(scopedClient, target)
        : target.leafId
          ? `${target.tabId}:${target.leafId}`
          : undefined
      if (!paneKey) {
        continue
      }
      navigateToPlace(place, target.worktreeId, paneKey)
      return true
    } finally {
      acquired?.release()
    }
  }
  return false
}
