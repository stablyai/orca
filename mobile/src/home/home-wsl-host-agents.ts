// Agents of the servers a desktop relays to on Home, listed under that desktop and labelled with the server.
// Its own WSL hosts also add their workspace counts to its card.
import { groupedBy } from '../../../src/shared/collections/grouped-by'
import type { MobileRelayHost } from '../../../src/shared/remote-runtime/relay/mobile-relay-hosts-contract'
import { liveHostAgents } from '../agents/agent-list-rows'
import type { DirectPairing } from '../host-descriptors/direct-pairing-installations'
import type { ConnectionState } from '../transport/connection/connection-state'
import {
  homeAgentEntries,
  type HomeAgentEntry,
  type HostWorktreeInfo
} from '../worktree/catalog/home-worktree-info'
import type { Worktree } from '../worktree/workspace-list/workspace-list-types'
import { isWorktreeActive } from '../worktree/workspace-list/workspace-row-filtering'

/**
 * Relayed hosts that are up and announce row changes: the desktop's own WSL hosts, plus its other paired
 * servers when `servers` (the desktop reads their rows by server delta, so a per-notice read is cheap).
 */
export function homeWslHosts(
  hosts: readonly MobileRelayHost[],
  servers: boolean
): MobileRelayHost[] {
  return hosts.filter(
    (host) =>
      (host.wsl !== undefined || servers) &&
      host.health === 'available' &&
      host.rowChanges === true &&
      host.relay === 'ready'
  )
}

/** A relayed host whose rows its desktop can't send in one reply: Home shows it unavailable. */
export const HOME_ROWS_TOO_LARGE = 'too-large'
export type HomeWslHostRows = readonly Worktree[] | typeof HOME_ROWS_TOO_LARGE

/** One WSL host Home reads, and the one desktop it reads it through. */
export type HomeWslHostPick = { desktopHostId: string; host: MobileRelayHost }

/**
 * Each relayed host once, through the first live desktop in Home's order that lists it; a WSL host
 * through its own desktop, even when another desktop pairs it, since only that desktop counts it.
 * Copies of one store share an installation id: they are apart only when both name a different
 * running process, so a host from a desktop that names none is never listed beside another copy.
 */
export function pickHomeWslHosts(
  hostIds: readonly string[],
  reads: Readonly<Record<string, readonly MobileRelayHost[] | undefined>>
): HomeWslHostPick[] {
  const pickedByInstallation = new Map<string, number[]>()
  const picks: HomeWslHostPick[] = []
  for (const desktopHostId of hostIds) {
    for (const host of reads[desktopHostId] ?? []) {
      const installation = host.installationId
      const picked =
        installation === undefined ? [] : (pickedByInstallation.get(installation) ?? [])
      const [at, alsoAt] = picked.filter((index) => sameProcess(picks[index]?.host, host))
      if (at === undefined) {
        if (installation !== undefined) {
          pickedByInstallation.set(installation, [...picked, picks.length])
        }
        picks.push({ desktopHostId, host })
      } else if (
        alsoAt === undefined &&
        host.wsl !== undefined &&
        picks[at]?.host.wsl === undefined
      ) {
        // Only a host matching one pick takes its place: one matching two could be either copy.
        picks[at] = { desktopHostId, host }
      }
    }
  }
  return picks
}

function sameProcess(
  picked: Pick<MobileRelayHost, 'runtimeId'> | undefined,
  host: MobileRelayHost
): boolean {
  return (
    picked?.runtimeId === undefined ||
    host.runtimeId === undefined ||
    picked.runtimeId === host.runtimeId
  )
}

type Projected = { hostId: string; label: string; entries: readonly HomeAgentEntry[] }
const projected = new WeakMap<readonly Worktree[], Projected>()

// Cached per rows array: a delta that changed nothing keeps the array, and so the entries.
function wslHostAgentEntries(
  rows: readonly Worktree[],
  host: Pick<MobileRelayHost, 'hostId' | 'label'>
): readonly HomeAgentEntry[] {
  const cached = projected.get(rows)
  if (cached && cached.hostId === host.hostId && cached.label === host.label) {
    return cached.entries
  }
  const active = rows.filter((row) => row.isArchived !== true)
  const executionHost = { id: host.hostId, label: host.label }
  const entries =
    active.length > 0 ? homeAgentEntries(active).map((entry) => ({ ...entry, executionHost })) : []
  projected.set(rows, { hostId: host.hostId, label: host.label, entries })
  return entries
}

type Added = {
  wslWorkspaces?: {
    hostId: MobileRelayHost['hostId']
    installationId?: string
    rows: readonly Worktree[]
  }[]
  agents: HomeAgentEntry[]
  totalWorktrees: number
  activeCount: number
  tooLargeHosts?: { hostId: string; label: string }[]
}

/** The phone's direct pairings by host, and each host's connection state. */
export type HomeDirectPairings = {
  pairings: ReadonlyMap<string, DirectPairing>
  hostStates: Readonly<Record<string, ConnectionState>>
}

type ListedDirectPairing = DirectPairing & { hostId: string }

function directPairingLookup(pairings: ListedDirectPairing[]) {
  const byStore = groupedBy(pairings, (pairing) => pairing.installationId)
  let byRuntime: Map<string | undefined, ListedDirectPairing[]> | undefined
  return (host: MobileRelayHost) => {
    const store = host.installationId ? byStore.get(host.installationId) : undefined
    if (!host.runtimeId || (host.installationId && !byStore.has(null))) {
      return store
    }
    // When either route lacks a store id, require the exact process. Never join conflicting stores.
    byRuntime ??= groupedBy(pairings, (pairing) => pairing.runtimeId)
    const sameRuntime = byRuntime.get(host.runtimeId)
    if (!host.installationId) {
      return sameRuntime
    }
    const runtimeOnly = sameRuntime?.filter((pairing) => !pairing.installationId)
    return runtimeOnly?.length ? [...(store ?? []), ...runtimeOnly] : store
  }
}

/**
 * Direct pairings split into live (listed under the phone's own connection, so their relayed copies
 * stay out) and non-live (whose stale last-seen agents yield while a live relay lists that host).
 */
function indexDirectPairings(
  worktreeInfo: Readonly<Record<string, HostWorktreeInfo>>,
  direct: HomeDirectPairings | undefined
) {
  const live: ListedDirectPairing[] = []
  const nonLive: ListedDirectPairing[] = []
  if (direct) {
    for (const [hostId, pairing] of direct.pairings) {
      const target =
        liveHostAgents(worktreeInfo[hostId], direct.hostStates[hostId]) !== undefined
          ? live
          : nonLive
      target.push({ ...pairing, hostId })
    }
  }
  return { live: directPairingLookup(live), nonLive: directPairingLookup(nonLive) }
}

// Same running process, or a relay still naming a process id this direct connection replaced in place (#71906).
function matchesDirectPairing(pairing: ListedDirectPairing, host: MobileRelayHost): boolean {
  return (
    sameProcess(pairing, host) ||
    (host.runtimeId !== undefined && (pairing.staleRuntimeIds?.has(host.runtimeId) ?? false))
  )
}

/** Each desktop's live agents with its relayed hosts' added, and its WSL hosts' counts; unchanged when none. */
export function withWslHostAgents(
  worktreeInfo: Readonly<Record<string, HostWorktreeInfo>>,
  picks: readonly HomeWslHostPick[],
  rows: readonly (HomeWslHostRows | undefined)[],
  direct?: HomeDirectPairings
): Readonly<Record<string, HostWorktreeInfo>> {
  if (picks.length === 0) {
    return worktreeInfo
  }
  const added = new Map<string, Added>()
  const supersededDirectHosts = new Set<string>()
  const directIndex = indexDirectPairings(worktreeInfo, direct)
  for (const [at, { desktopHostId, host }] of picks.entries()) {
    const info = worktreeInfo[desktopHostId]
    const hostRows = rows[at]
    // Only beside the desktop's own live list: an offline desktop shows what it last counted.
    if (!info?.agents || hostRows === undefined) {
      continue
    }
    const ownAgents = info.agents
    const desktopLive = direct
      ? liveHostAgents(info, direct.hostStates[desktopHostId]) !== undefined
      : true
    const listedDirectly = directIndex.live(host)
    if (listedDirectly?.some((pairing) => matchesDirectPairing(pairing, host))) {
      continue
    }
    const staleDirect = directIndex.nonLive(host)
    // Exact runtime matches do not make a lone saved installation ambiguous.
    const multipleCopies =
      staleDirect &&
      staleDirect.length > 1 &&
      staleDirect.filter((pairing) => pairing.installationId === host.installationId).length > 1
    const matchesStale = (pairing: ListedDirectPairing): boolean =>
      multipleCopies
        ? host.runtimeId !== undefined &&
          (pairing.runtimeId === host.runtimeId ||
            (pairing.staleRuntimeIds?.has(host.runtimeId) ?? false))
        : matchesDirectPairing(pairing, host)
    const hasDirectRows = (hostId: string): boolean => {
      const directInfo = worktreeInfo[hostId]
      return directInfo?.lastSeenAgents !== undefined || directInfo?.agents !== undefined
    }
    const ensureAdded = (): Added => {
      const next = added.get(desktopHostId) ?? {
        agents: [...ownAgents],
        totalWorktrees: info.totalWorktrees,
        activeCount: info.activeCount
      }
      added.set(desktopHostId, next)
      return next
    }
    if (
      !desktopLive &&
      host.wsl === undefined &&
      staleDirect?.some((pairing) => matchesStale(pairing) && hasDirectRows(pairing.hostId))
    ) {
      continue
    }
    if (hostRows === HOME_ROWS_TOO_LARGE) {
      const sum = ensureAdded()
      sum.tooLargeHosts = [...(sum.tooLargeHosts ?? []), { hostId: host.hostId, label: host.label }]
      continue
    }
    // A live relayed list supersedes any non-live direct pairing's stale agents so rows never double.
    if (desktopLive && host.health === 'available' && host.relay === 'ready' && staleDirect) {
      for (const pairing of staleDirect) {
        if (matchesStale(pairing) && hasDirectRows(pairing.hostId)) {
          supersededDirectHosts.add(pairing.hostId)
        }
      }
    }
    if (hostRows.length === 0) {
      continue
    }
    const sum = ensureAdded()
    sum.agents.push(...wslHostAgentEntries(hostRows, host))
    // A paired server is another computer; only a WSL host holds the desktop's own projects.
    if (host.wsl === undefined) {
      continue
    }
    // After the WSL move the host owns the desktop's projects, so its card must count them too.
    // Bot homes are listed as bots, so like the desktop's own count this leaves them out.
    const listed = hostRows.filter((row) => row.isArchived !== true && row.botHome !== true)
    if (info.rows && listed.length) {
      sum.wslWorkspaces ??= []
      sum.wslWorkspaces.push({
        hostId: host.hostId,
        ...(host.installationId ? { installationId: host.installationId } : {}),
        rows: listed
      })
    }
    sum.totalWorktrees += listed.length
    sum.activeCount += listed.filter(isWorktreeActive).length
  }
  if (added.size === 0 && supersededDirectHosts.size === 0) {
    return worktreeInfo
  }
  const merged: Record<string, HostWorktreeInfo> = { ...worktreeInfo }
  for (const [desktopHostId, sum] of added) {
    const info = worktreeInfo[desktopHostId]
    if (info) {
      merged[desktopHostId] = { ...info, ...sum }
    }
  }
  for (const directHostId of supersededDirectHosts) {
    const info = merged[directHostId]
    if (!info) {
      continue
    }
    // Preserve any WSL/relayed rows merged onto this host while stripping only its own stale rows.
    const relayed = added.has(directHostId)
      ? info.agents?.filter((entry) => entry.executionHost !== undefined)
      : undefined
    const { agents: _agents, lastSeenAgents: _lastSeenAgents, ...rest } = info
    merged[directHostId] = relayed && relayed.length > 0 ? { ...rest, agents: relayed } : rest
  }
  return merged
}
