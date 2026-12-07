import * as z from 'zod'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../src/shared/execution-host/execution-host'
import type { TerminalClientFocusTarget } from '../../../../src/shared/terminal/client-focus/terminal-client-focus-protocol'
import type { PendingMobileTerminalLink } from '../../components/markdown/links/markdown-terminal-link-handler'
import { decodeHostStatusReply, readHostStatusReply } from '../../query/host-status-query'
import { openMobileAgentMessageTerminal } from '../../session/tabs/mobile-agent-message-terminal'
import { sessionTabsListRead } from '../../session/tabs/mobile-session-tab-read-operations'
import type { HostClientAcquisition } from '../../transport/connection/host-client-acquisition-registry'
import type { RpcClientContextValue } from '../../transport/connection/rpc-client-context-contract'
import type { HostStatusReply } from '../../transport/hosts/host-status-reply-schema'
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

// Stay under the server's 10s focus wait so mobile stops navigating before the CLI times out.
export const CLIENT_FOCUS_REQUEST_TIMEOUT_MS = 8_000
export const TERMINAL_LINK_OPEN_TIMEOUT_MS = 10_000
export const DEADLINE_EXCEEDED = Symbol('deadline-exceeded')

export type ProbedDirectHostIdentity = {
  runtimeId: string | null
  installationId: string | null
  machineName: string | null
}

/** Builds a direct host candidate using authoritative live status when connected and retained verified identities while idle. */
export function buildDirectHostCandidate(args: {
  hostId: string
  name?: string
  liveStatus?: HostStatusReply
  recorded?: {
    machineName?: string | null
    runtimeId?: string | null
    installationId?: string | null
  } | null
  recordedInstallationId?: string | null
  profile?: {
    lastKnownMachineName?: string
    lastKnownRuntimeId?: string
    lastKnownInstallationId?: string
  }
}): MobileTerminalDirectHostCandidate {
  const hasLiveStatus = args.liveStatus !== undefined
  const machineName = hasLiveStatus
    ? args.liveStatus?.machineName?.trim() || null
    : (args.recorded?.machineName ?? args.profile?.lastKnownMachineName ?? null)
  return {
    hostId: args.hostId,
    name: args.name || machineName || args.hostId,
    machineName,
    runtimeId: hasLiveStatus
      ? args.liveStatus?.runtimeId?.trim() || null
      : (args.recorded?.runtimeId ?? args.profile?.lastKnownRuntimeId ?? null),
    installationId: hasLiveStatus
      ? args.liveStatus?.hostDescriptor?.installationId?.trim() || null
      : (args.recordedInstallationId ??
        args.recorded?.installationId ??
        args.profile?.lastKnownInstallationId ??
        null),
    hasLiveStatus
  }
}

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

/** Reads a connected direct host's live identity within `deadline` so offline/renamed pairings can be matched. */
export async function probeDirectHostIdentity(
  _hostId: string,
  client: RpcClient,
  deadline: number,
  onStatus?: (status: HostStatusReply) => void
): Promise<ProbedDirectHostIdentity | null> {
  const remainingMs = deadline - Date.now()
  if (remainingMs <= 0 || client.getState() !== 'connected') {
    return null
  }
  try {
    const reply = await raceWithDeadline(
      readHostStatusReply(client, {
        timeoutMs: Math.min(4_000, remainingMs),
        failWhenDisconnected: true
      }),
      deadline
    )
    if (reply === DEADLINE_EXCEEDED || Date.now() >= deadline) {
      return null
    }
    const status = decodeHostStatusReply(reply)?.status
    if (!status) {
      return null
    }
    onStatus?.(status)
    return {
      runtimeId: status.runtimeId?.trim() || null,
      installationId: status.hostDescriptor?.installationId?.trim() || null,
      machineName: status.machineName?.trim() || null
    }
  } catch {
    return null
  }
}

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
  if (byHandle) {
    return byHandle.leafId ? `${byHandle.parentTabId ?? byHandle.id}:${byHandle.leafId}` : undefined
  }
  const inParentTab = terminalTabs.filter((tab) => (tab.parentTabId ?? tab.id) === target.tabId)
  const fallback =
    inParentTab.length === 1 ? inParentTab[0] : !target.handle ? inParentTab[0] : undefined
  if (!fallback?.leafId) {
    return undefined
  }
  if (target.handle && fallback.terminal && fallback.terminal !== target.handle) {
    return undefined
  }
  return `${fallback.parentTabId ?? fallback.id}:${fallback.leafId}`
}

export async function resolvePaneKeyForFocusTarget(
  client: RpcClient,
  target: TerminalClientFocusTarget,
  deadline?: number
): Promise<string | undefined> {
  if (client.getState() !== 'connected') {
    return undefined
  }
  if (deadline !== undefined && Date.now() >= deadline) {
    return undefined
  }
  if (target.leafId) {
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

function needsIdentityDiscovery(
  host: MobileTerminalDirectHostCandidate,
  clientsByHostId: ReadonlyMap<string, RpcClient>
): boolean {
  if (host.hasLiveStatus === true) {
    return false
  }
  if (host.hasLiveStatus === false) {
    return true
  }
  const connected = clientsByHostId.get(host.hostId)?.getState() === 'connected'
  return !(connected && Boolean(host.runtimeId || host.installationId))
}

async function discoverUnprobedDirectHostIdentities(args: {
  directHosts: readonly MobileTerminalDirectHostCandidate[]
  clientsByHostId: ReadonlyMap<string, RpcClient>
  rpcClients: Pick<
    RpcClientContextValue,
    'acquire' | 'release' | 'getAllClients' | 'subscribeAllHosts' | 'subscribeHostState'
  >
  isCurrent: () => boolean
  deadline: number
  probeHostIdentity: (
    hostId: string,
    client: RpcClient,
    deadline: number
  ) => Promise<ProbedDirectHostIdentity | null>
}): Promise<{
  directHosts: MobileTerminalDirectHostCandidate[]
  clientsByHostId: Map<string, RpcClient>
  acquiredProbes: Map<string, { client: RpcClient; release: () => void }>
}> {
  const nextClients = new Map(args.clientsByHostId)
  const acquiredProbes = new Map<string, { client: RpcClient; release: () => void }>()
  const unprobed = args.directHosts.filter((host) => needsIdentityDiscovery(host, args.clientsByHostId))
  const remainingMs = args.deadline - Date.now()
  if (unprobed.length === 0 || !args.isCurrent() || remainingMs <= 0) {
    return { directHosts: [...args.directHosts], clientsByHostId: nextClients, acquiredProbes }
  }
  // Reserve part of the shared deadline for navigation/RPC after discovery completes.
  const probeDeadline = Math.min(
    args.deadline,
    Date.now() + Math.max(1, Math.floor(remainingMs * 0.6))
  )
  const probedByHostId = new Map<string, ProbedDirectHostIdentity>()
  await Promise.all(
    unprobed.map(async (host) => {
      const existing =
        args.rpcClients.getAllClients().find((entry) => entry.hostId === host.hostId)?.client ??
        nextClients.get(host.hostId)
      const acquired = await acquireConnectedHostClient(
        args.rpcClients,
        host.hostId,
        () => args.isCurrent() && Date.now() < probeDeadline,
        probeDeadline,
        existing
      )
      if (!acquired) {
        return
      }
      try {
        const identity = await args.probeHostIdentity(host.hostId, acquired.client, probeDeadline)
        if (!identity || !args.isCurrent() || Date.now() >= args.deadline) {
          acquired.release()
          return
        }
        probedByHostId.set(host.hostId, identity)
        acquiredProbes.set(host.hostId, acquired)
        nextClients.set(host.hostId, acquired.client)
      } catch {
        acquired.release()
      }
    })
  )
  const directHosts = args.directHosts.map((host) => {
    const probed = probedByHostId.get(host.hostId)
    if (!probed) {
      return host
    }
    return {
      ...host,
      runtimeId: probed.runtimeId,
      installationId: probed.installationId,
      machineName: probed.machineName,
      hasLiveStatus: true
    }
  })
  return { directHosts, clientsByHostId: nextClients, acquiredProbes }
}

function releaseUnusedProbes(
  acquiredProbes: Map<string, { client: RpcClient; release: () => void }>,
  keepHostIds: ReadonlySet<string>
): void {
  for (const [hostId, probe] of acquiredProbes) {
    if (!keepHostIds.has(hostId)) {
      probe.release()
      acquiredProbes.delete(hostId)
    }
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
    allClients: readonly { hostId: string; client: RpcClient }[],
    deadline?: number
  ) => Promise<CollectedMobileHostCandidates>
  probeHostIdentity?: (
    hostId: string,
    client: RpcClient,
    deadline: number
  ) => Promise<ProbedDirectHostIdentity | null>
  openTerminal?: typeof openMobileAgentMessageTerminal
  openTimeoutMs?: number
  navigateToPlace: (place: MobileTerminalHostPlace, worktreeId: string, paneKey?: string) => void
}): Promise<MobileTerminalLinkExecutionResult> {
  const { link, isCurrent, rpcClients, navigateToPlace } = args
  const deadline = Date.now() + (args.openTimeoutMs ?? TERMINAL_LINK_OPEN_TIMEOUT_MS)
  const probeIdentity = args.probeHostIdentity ?? probeDirectHostIdentity
  const acquiredProbes = new Map<string, { client: RpcClient; release: () => void }>()
  try {
    const originTargets = resolveOriginScopedMobileTerminalTargets(link.reference, link.origin)
    let targets: MobileTerminalHostPlace[]
    let clientsByHostId: Map<string, RpcClient>
    if (originTargets) {
      targets = originTargets
      clientsByHostId = new Map(
        rpcClients.getAllClients().map((entry) => [entry.hostId, entry.client])
      )
    } else {
      const collectedResult = await raceWithDeadline(
        args.collectCandidates(rpcClients.getAllClients(), deadline),
        deadline
      )
      if (!isCurrent()) {
        return { kind: 'stale' }
      }
      if (collectedResult === DEADLINE_EXCEEDED || Date.now() >= deadline) {
        return { kind: 'unavailable' }
      }
      let directHosts = collectedResult.directHosts
      clientsByHostId = new Map(collectedResult.clientsByHostId)
      let resolution = resolveMobileTerminalEnvironmentTargets(
        link.reference,
        link.origin,
        directHosts,
        collectedResult.relayedHosts
      )
      if (
        (resolution.kind === 'missing' || resolution.kind === 'ambiguous') &&
        Date.now() < deadline
      ) {
        const discovered = await discoverUnprobedDirectHostIdentities({
          directHosts,
          clientsByHostId,
          rpcClients,
          isCurrent,
          deadline,
          probeHostIdentity: probeIdentity
        })
        for (const [hostId, probe] of discovered.acquiredProbes) {
          acquiredProbes.set(hostId, probe)
        }
        if (!isCurrent()) {
          return { kind: 'stale' }
        }
        if (Date.now() >= deadline) {
          return { kind: 'unavailable' }
        }
        directHosts = discovered.directHosts
        clientsByHostId = discovered.clientsByHostId
        resolution = resolveMobileTerminalEnvironmentTargets(
          link.reference,
          link.origin,
          directHosts,
          collectedResult.relayedHosts
        )
      }
      if (resolution.kind === 'ambiguous') {
        return { kind: 'ambiguous', environment: link.reference.environment ?? '' }
      }
      if (resolution.kind === 'missing') {
        return { kind: 'missing', environment: link.reference.environment ?? '' }
      }
      targets = resolution.targets
      releaseUnusedProbes(acquiredProbes, new Set(targets.map((place) => place.hostId)))
    }

    const openTerminal = args.openTerminal ?? openMobileAgentMessageTerminal
    const pending = sortPlacesConnectedFirst(targets, clientsByHostId)
    const yieldedPlaces = new Set<MobileTerminalHostPlace>()

    while (pending.length > 0) {
      if (!isCurrent()) {
        return { kind: 'stale' }
      }
      if (Date.now() >= deadline) {
        break
      }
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
        if (Date.now() >= deadline) {
          break
        }
        const scopedClient = scopedClientForPlace(acquired.client, place)
        const opened = await openTerminal(scopedClient, link.reference.handle, isCurrent, deadline)
        if (!isCurrent()) {
          return { kind: 'stale' }
        }
        if (Date.now() >= deadline) {
          break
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
  } finally {
    for (const probe of acquiredProbes.values()) {
      probe.release()
    }
  }
}

/** Handles incoming `terminalFocusRequested` under one shared deadline including discovery and connection. */
export async function executeMobileClientFocusRequest(args: {
  originHostId: string
  originClient: RpcClient
  target: TerminalClientFocusTarget
  rpcClients: Pick<
    RpcClientContextValue,
    'acquire' | 'release' | 'getAllClients' | 'subscribeAllHosts' | 'subscribeHostState'
  >
  collectCandidates: (
    allClients: readonly { hostId: string; client: RpcClient }[],
    deadline?: number
  ) => Promise<CollectedMobileHostCandidates>
  probeHostIdentity?: (
    hostId: string,
    client: RpcClient,
    deadline: number
  ) => Promise<ProbedDirectHostIdentity | null>
  resolvePaneKey?: typeof resolvePaneKeyForFocusTarget
  requestTimeoutMs?: number
  navigateToPlace: (place: MobileTerminalHostPlace, worktreeId: string, paneKey?: string) => void
}): Promise<boolean> {
  const { originHostId, originClient, target, rpcClients, navigateToPlace } = args
  const totalDeadline = Date.now() + (args.requestTimeoutMs ?? CLIENT_FOCUS_REQUEST_TIMEOUT_MS)
  const probeIdentity = args.probeHostIdentity ?? probeDirectHostIdentity
  const acquiredProbes = new Map<string, { client: RpcClient; release: () => void }>()
  try {
    const hasRemoteSelector = Boolean(
      target.targetRuntimeId || target.environmentId || target.environmentName
    )
    let places: MobileTerminalHostPlace[]
    let clientsByHostId: Map<string, RpcClient>
    if (!hasRemoteSelector) {
      places = [{ hostId: originHostId }]
      clientsByHostId = new Map([[originHostId, originClient]])
    } else {
      const collectedResult = await raceWithDeadline(
        args.collectCandidates(rpcClients.getAllClients(), totalDeadline),
        totalDeadline
      )
      if (collectedResult === DEADLINE_EXCEEDED || Date.now() >= totalDeadline) {
        return false
      }
      let directHosts = collectedResult.directHosts
      clientsByHostId = new Map(collectedResult.clientsByHostId)
      places = resolveMobileClientFocusTargets(
        originHostId,
        target,
        directHosts,
        collectedResult.relayedHosts
      )
      if (places.length === 0 && Date.now() < totalDeadline) {
        const discovered = await discoverUnprobedDirectHostIdentities({
          directHosts,
          clientsByHostId,
          rpcClients,
          isCurrent: () => Date.now() < totalDeadline,
          deadline: totalDeadline,
          probeHostIdentity: probeIdentity
        })
        for (const [hostId, probe] of discovered.acquiredProbes) {
          acquiredProbes.set(hostId, probe)
        }
        if (Date.now() >= totalDeadline) {
          return false
        }
        directHosts = discovered.directHosts
        clientsByHostId = discovered.clientsByHostId
        places = resolveMobileClientFocusTargets(
          originHostId,
          target,
          directHosts,
          collectedResult.relayedHosts
        )
      }
      releaseUnusedProbes(acquiredProbes, new Set(places.map((place) => place.hostId)))
      places = sortPlacesConnectedFirst(places, clientsByHostId)
    }

    const resolvePane = args.resolvePaneKey ?? resolvePaneKeyForFocusTarget
    for (let index = 0; index < places.length; index++) {
      if (Date.now() >= totalDeadline) {
        break
      }
      const place = places[index]!
      const connectDeadline = computeRouteConnectDeadline({
        now: Date.now(),
        deadline: totalDeadline,
        remainingPlaces: places.slice(index)
      })
      const liveClient =
        rpcClients.getAllClients().find((entry) => entry.hostId === place.hostId)?.client ??
        clientsByHostId.get(place.hostId)
      const acquired = await acquireConnectedHostClient(
        rpcClients,
        place.hostId,
        () => Date.now() < totalDeadline,
        connectDeadline,
        liveClient
      )
      if (!acquired) {
        continue
      }
      try {
        if (Date.now() >= totalDeadline) {
          break
        }
        const scopedClient = scopedClientForPlace(acquired.client, place)
        const paneKey = await raceWithDeadline(
          resolvePane(scopedClient, target, totalDeadline),
          totalDeadline
        )
        if (paneKey === DEADLINE_EXCEEDED || Date.now() >= totalDeadline) {
          break
        }
        if (!paneKey) {
          continue
        }
        navigateToPlace(place, target.worktreeId, paneKey)
        return true
      } finally {
        acquired.release()
      }
    }
    return false
  } finally {
    for (const probe of acquiredProbes.values()) {
      probe.release()
    }
  }
}
