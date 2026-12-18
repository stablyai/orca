// Agents of the servers a desktop relays to on Home, listed under that desktop and labelled with the server.
// Its own WSL hosts also add their workspace counts to its card.
import type { MobileRelayHost } from '../../../src/shared/remote-runtime/relay/mobile-relay-hosts-contract'
import { liveHostAgents } from '../agents/agent-list-rows'
import {
  isStaleRelayedRuntimeId,
  type DirectPairing
} from '../host-descriptors/direct-pairing-installations'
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
 * Pairings whose agents Home lists live under the phone's own connection.
 * Their relayed copies stay out, so an agent lists once; while that connection redials, the relayed copy shows.
 */
function directlyListedPairings(
  worktreeInfo: Readonly<Record<string, HostWorktreeInfo>>,
  direct: HomeDirectPairings | undefined
): ReadonlyMap<string, ListedDirectPairing[]> {
  const listed = new Map<string, ListedDirectPairing[]>()
  if (!direct) {
    return listed
  }
  for (const [hostId, pairing] of direct.pairings) {
    if (liveHostAgents(worktreeInfo[hostId], direct.hostStates[hostId]) !== undefined) {
      listed.set(pairing.installationId, [
        ...(listed.get(pairing.installationId) ?? []),
        { ...pairing, hostId }
      ])
    }
  }
  return listed
}

/** Each desktop's live agents with its relayed hosts' added, and its WSL hosts' counts; unchanged when none. */
export function withWslHostAgents(
  worktreeInfo: Readonly<Record<string, HostWorktreeInfo>>,
  picks: readonly HomeWslHostPick[],
  rows: readonly (HomeWslHostRows | undefined)[],
  direct?: HomeDirectPairings
): Readonly<Record<string, HostWorktreeInfo>> {
  const added = new Map<string, Added>()
  const directlyListed = directlyListedPairings(worktreeInfo, direct)
  for (const [at, { desktopHostId, host }] of picks.entries()) {
    const info = worktreeInfo[desktopHostId]
    const hostRows = rows[at]
    // Only beside the desktop's own live list: an offline desktop shows what it last counted.
    if (!info?.agents || !hostRows?.length) {
      continue
    }
    const listedDirectly =
      host.installationId !== undefined ? directlyListed.get(host.installationId) : undefined
    // Same running process, or a relay still naming a process id that a live direct connection
    // replaced in place (#71906). Only that connection's live list hides it: once it is gone the
    // relay fallback shows, even beside another live clone of the store (#63444).
    if (
      listedDirectly?.some(
        (pairing) =>
          sameProcess(pairing, host) || isStaleRelayedRuntimeId(pairing.hostId, host.runtimeId)
      )
    ) {
      continue
    }
    const sum = added.get(desktopHostId) ?? {
      agents: [...info.agents],
      totalWorktrees: info.totalWorktrees,
      activeCount: info.activeCount
    }
    added.set(desktopHostId, sum)
    if (hostRows === HOME_ROWS_TOO_LARGE) {
      sum.tooLargeHosts = [...(sum.tooLargeHosts ?? []), { hostId: host.hostId, label: host.label }]
      continue
    }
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
  if (added.size === 0) {
    return worktreeInfo
  }
  const merged: Record<string, HostWorktreeInfo> = { ...worktreeInfo }
  for (const [desktopHostId, sum] of added) {
    const info = worktreeInfo[desktopHostId]
    if (info) {
      merged[desktopHostId] = { ...info, ...sum }
    }
  }
  return merged
}
