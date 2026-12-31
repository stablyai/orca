// Agents of the servers a desktop relays to on Home, listed under that desktop and labelled with the server.
// Its own WSL hosts also add their workspace counts to its card.
import { groupedBy } from '#shared/collections/grouped-by'
import type { MobileRelayHost } from '#shared/remote-runtime/relay/mobile-relay-hosts-contract'
import { liveHostAgents } from '../agents/agent-list-rows'
import type { DirectPairing } from '../host-descriptors/direct-pairing-installations'
import type { ConnectionState } from '../transport/connection/connection-state'
import {
  homeAgentEntries,
  type HomeAgentEntry,
  type HostWorktreeInfo
} from '../worktree/catalog/home-worktree-info'
import type { MobileLineageStores } from '../worktree/agent-lineage/mobile-workspace-lineage'
import type { WorktreeCatalogRows } from '../worktree/catalog/worktree-catalog-snapshot-client'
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
type SeenRows = WorktreeCatalogRows & { writesSeen: number }
export type HomeWslHostRows = SeenRows | typeof HOME_ROWS_TOO_LARGE

export type HomeWslHostList = {
  hasRoster: boolean
  available: readonly MobileRelayHost[]
  stores: MobileLineageStores
  /** It passes on what is asked of those hosts' threads. */
  relaysThreads: boolean
}

/** One WSL host Home reads, and the one desktop it reads it through. */
export type HomeWslHostPick = {
  desktopHostId: string
  host: MobileRelayHost
  relaysThreads: boolean
}

/**
 * Each relayed host once, through the first live desktop in Home's order that lists it; a WSL host
 * through its own desktop, even when another desktop pairs it, since only that desktop counts it.
 * Copies of one store share an installation id: they are apart only when both name a different
 * running process, so a host from a desktop that names none is never listed beside another copy.
 */
export function pickHomeWslHosts(
  hostIds: readonly string[],
  reads: Readonly<Record<string, HomeWslHostList | undefined>>
): HomeWslHostPick[] {
  const pickedByInstallation = new Map<string, number[]>()
  const picks: HomeWslHostPick[] = []
  for (const desktopHostId of hostIds) {
    const read = reads[desktopHostId]
    if (!read) {
      continue
    }
    const { relaysThreads } = read
    for (const host of read.available) {
      const installation = host.installationId
      const picked =
        installation === undefined ? [] : (pickedByInstallation.get(installation) ?? [])
      const [at, alsoAt] = picked.filter((index) => sameProcess(picks[index]?.host, host))
      if (at === undefined) {
        if (installation !== undefined) {
          pickedByInstallation.set(installation, [...picked, picks.length])
        }
        picks.push({ desktopHostId, host, relaysThreads })
      } else if (
        alsoAt === undefined &&
        host.wsl !== undefined &&
        picks[at]?.host.wsl === undefined
      ) {
        // Only a host matching one pick takes its place: one matching two could be either copy.
        picks[at] = { desktopHostId, host, relaysThreads }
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

/** Marks each live desktop's relayed hosts that no agents have been read from. */
export function withUnreadRelayedHosts(
  worktreeInfo: Readonly<Record<string, HostWorktreeInfo>>,
  reads: Readonly<Record<string, HomeWslHostList | undefined>>,
  picks: readonly HomeWslHostPick[],
  rows: readonly (HomeWslHostRows | undefined)[]
): Readonly<Record<string, HostWorktreeInfo>> {
  const unread = Object.entries(worktreeInfo).flatMap(([hostId, info]) => {
    if (!info.agents) {
      return []
    }
    const read = reads[hostId]
    const unreadRelayedHosts =
      read && (read.hasRoster || read.available.length > 0)
        ? picks.flatMap(({ desktopHostId, host }, at) =>
            desktopHostId === hostId && (rows[at] === undefined || rows[at] === HOME_ROWS_TOO_LARGE)
              ? [host.hostId]
              : []
          )
        : ('all' as const)
    return unreadRelayedHosts.length > 0 ? [[hostId, { ...info, unreadRelayedHosts }]] : []
  })
  return unread.length > 0 ? { ...worktreeInfo, ...Object.fromEntries(unread) } : worktreeInfo
}

type Projected = {
  hostId: string
  label: string
  threads: boolean
  entries: readonly HomeAgentEntry[]
}
const projected = new WeakMap<readonly Worktree[], Projected>()

// Cached per rows array: a delta that changed nothing keeps the array, and so the entries.
function wslHostAgentEntries(
  rows: readonly Worktree[],
  host: Pick<MobileRelayHost, 'hostId' | 'label'>,
  threads: boolean
): readonly HomeAgentEntry[] {
  const cached = projected.get(rows)
  if (
    cached &&
    cached.hostId === host.hostId &&
    cached.label === host.label &&
    cached.threads === threads
  ) {
    return cached.entries
  }
  const active = rows.filter((row) => row.isArchived !== true)
  const executionHost = { id: host.hostId, label: host.label }
  const entries = homeAgentEntries(active).map((entry) => {
    const { thread, ...agent } = entry.agent
    // Its desktop would refuse to put this thread aside, so the row is offered none of it.
    return { ...entry, ...(thread && !threads ? { agent } : {}), executionHost }
  })
  projected.set(rows, { hostId: host.hostId, label: host.label, threads, entries })
  return entries
}

type Added = {
  wslWorkspaces?: {
    hostId: MobileRelayHost['hostId']
    writesSeen?: number
    rows: readonly Worktree[]
  }[]
  agents: HomeAgentEntry[]
  threadHosts: NonNullable<HomeAgentEntry['executionHost']>[]
  totalWorktrees: number
  activeCount: number
  tooLargeHosts?: { hostId: string; label: string }[]
}

/** The phone's direct pairings by host, and each host's connection state. */
type HomeDirectPairings = {
  pairings: ReadonlyMap<string, DirectPairing>
  hostStates: Readonly<Record<string, ConnectionState>>
}

type ListedDirectPairing = DirectPairing & { hostId: string; catalogRuntimeId?: string }

function directPairingLookup(pairings: ListedDirectPairing[], stale: boolean) {
  const byStore = groupedBy(pairings, (pairing) => pairing.installationId)
  let byRuntime: Map<string | undefined, ListedDirectPairing[]> | undefined
  return (host: MobileRelayHost, runtimeId: string | undefined) => {
    const candidates = host.installationId ? byStore.get(host.installationId) : undefined
    const store = candidates?.filter((pairing) => {
      // Multiple stale copies of one store need a process match, including a known restart (#71906).
      if ((!stale || candidates.length === 1) && sameProcess(pairing, host)) {
        return true
      }
      return (
        host.runtimeId !== undefined &&
        (pairing.runtimeId === host.runtimeId || pairing.staleRuntimeIds?.has(host.runtimeId))
      )
    })
    if (!runtimeId || (host.installationId && !byStore.has(null))) {
      return store
    }
    // Only the snapshots identify the process that supplied the rows. Host descriptions refresh separately.
    byRuntime ??= groupedBy(pairings, (pairing) => pairing.catalogRuntimeId)
    const sameRuntime = byRuntime.get(runtimeId)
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
      target.push({ ...pairing, hostId, catalogRuntimeId: worktreeInfo[hostId]?.catalogRuntimeId })
    }
  }
  return { live: directPairingLookup(live, false), nonLive: directPairingLookup(nonLive, true) }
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
  for (const [at, { desktopHostId, host, relaysThreads }] of picks.entries()) {
    const info = worktreeInfo[desktopHostId]
    const snapshot = rows[at]
    // Only beside the desktop's own live list: an offline desktop shows what it last counted.
    if (!info?.agents || snapshot === undefined) {
      continue
    }
    const hostRows = snapshot === HOME_ROWS_TOO_LARGE ? snapshot : snapshot.worktrees
    const runtimeId = snapshot === HOME_ROWS_TOO_LARGE ? undefined : snapshot.runtimeId
    const ownAgents = info.agents
    const desktopLive = direct
      ? liveHostAgents(info, direct.hostStates[desktopHostId]) !== undefined
      : true
    if (directIndex.live(host, runtimeId)?.length) {
      continue
    }
    const staleDirect = directIndex.nonLive(host, runtimeId)
    const hasDirectRows = (hostId: string): boolean => {
      const directInfo = worktreeInfo[hostId]
      return directInfo?.lastSeenAgents !== undefined || directInfo?.agents !== undefined
    }
    const ensureAdded = (): Added => {
      const next = added.get(desktopHostId) ?? {
        agents: [...ownAgents],
        threadHosts: [],
        totalWorktrees: info.totalWorktrees,
        activeCount: info.activeCount
      }
      added.set(desktopHostId, next)
      return next
    }
    if (
      !desktopLive &&
      host.wsl === undefined &&
      staleDirect?.some((pairing) => hasDirectRows(pairing.hostId))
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
        if (hasDirectRows(pairing.hostId)) {
          supersededDirectHosts.add(pairing.hostId)
        }
      }
    }
    const sum = ensureAdded()
    if (relaysThreads) {
      sum.threadHosts.push({ id: host.hostId, label: host.label })
    }
    if (hostRows.length === 0) {
      continue
    }
    sum.agents.push(...wslHostAgentEntries(hostRows, host, relaysThreads))
    // A paired server is another computer; only a WSL host holds the desktop's own projects.
    if (host.wsl === undefined) {
      continue
    }
    // After the WSL move the host owns the desktop's projects, so its card must count them too.
    // Bot homes are listed as bots, so like the desktop's own count this leaves them out.
    const listed = hostRows.filter(
      (row) => row.isArchived !== true && row.botHome !== true && !row.idleCompanion
    )
    if (info.rows && listed.length) {
      sum.wslWorkspaces ??= []
      const writesSeen = snapshot === HOME_ROWS_TOO_LARGE ? undefined : snapshot.writesSeen
      sum.wslWorkspaces.push({ hostId: host.hostId, writesSeen, rows: listed })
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
