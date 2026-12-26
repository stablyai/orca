// Agents of the servers a desktop relays to on Home, listed under that desktop and labelled with the server.
// Its own WSL hosts also add their workspace counts to its card.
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

/** Marks each live desktop's relayed hosts that no agents have been read from. */
export function withUnreadRelayedHosts(
  worktreeInfo: Readonly<Record<string, HostWorktreeInfo>>,
  reads: Readonly<Record<string, readonly MobileRelayHost[] | undefined>>,
  picks: readonly HomeWslHostPick[],
  rows: readonly (HomeWslHostRows | undefined)[]
): Readonly<Record<string, HostWorktreeInfo>> {
  const unread = Object.entries(worktreeInfo).flatMap(([hostId, info]) => {
    if (!info.agents) {
      return []
    }
    const unreadRelayedHosts = reads[hostId]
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
  wslWorkspaces?: { hostId: MobileRelayHost['hostId']; rows: readonly Worktree[] }[]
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

/**
 * Direct pairings split into live (listed under the phone's own connection, so their relayed copies
 * stay out) and non-live (whose stale last-seen agents yield while a live relay lists that host).
 */
function indexDirectPairings(
  worktreeInfo: Readonly<Record<string, HostWorktreeInfo>>,
  direct: HomeDirectPairings | undefined
): {
  live: ReadonlyMap<string, ListedDirectPairing[]>
  nonLive: ReadonlyMap<string, ListedDirectPairing[]>
} {
  const live = new Map<string, ListedDirectPairing[]>()
  const nonLive = new Map<string, ListedDirectPairing[]>()
  if (!direct) {
    return { live, nonLive }
  }
  for (const [hostId, pairing] of direct.pairings) {
    const target =
      liveHostAgents(worktreeInfo[hostId], direct.hostStates[hostId]) !== undefined ? live : nonLive
    target.set(pairing.installationId, [
      ...(target.get(pairing.installationId) ?? []),
      { ...pairing, hostId }
    ])
  }
  return { live, nonLive }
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
    const listedDirectly =
      host.installationId !== undefined ? directIndex.live.get(host.installationId) : undefined
    if (listedDirectly?.some((pairing) => matchesDirectPairing(pairing, host))) {
      continue
    }
    const staleDirect =
      host.installationId !== undefined ? directIndex.nonLive.get(host.installationId) : undefined
    const matchesStale = (pairing: ListedDirectPairing): boolean =>
      staleDirect !== undefined && staleDirect.length > 1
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
      sum.wslWorkspaces.push({ hostId: host.hostId, rows: listed })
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
