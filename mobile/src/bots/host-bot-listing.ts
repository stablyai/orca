import type { BotGroup } from '../../../src/shared/bots/groups/bot-group'
import type { ConnectorAccessRequest } from '../../../src/shared/connector-bot-access-contract'
import type { BotSidebarView } from '../../../src/shared/bots/sidebar/bot-sidebar-view'
import type { BotListWaits } from '../../../src/shared/bots/automations/bot-list-waits'
import type { BotOthersWork } from '../../../src/shared/bots/sharing/bot-others-work'
import type { BotRowLineChat, BotRowLineLink } from '../../../src/shared/bots/sidebar/bot-row-line'
import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../../src/shared/execution-host/execution-host'
import type { MobileRelayHost } from '../../../src/shared/remote-runtime/relay/mobile-relay-hosts-contract'
import type { WorkspaceLineage, WorktreeLineage } from '../../../src/shared/worktree/lineage-types'
import {
  serverHostDesktopReach,
  serverHostHealth,
  serverHostHealthLabel
} from '../worktree/execution-hosts/server-host-health'
import { getHostHealthBadgeLabel } from '../worktree/execution-hosts/worktree-host-health'
import type { ListedBot } from './core/host-bots-operations'
import type { Translate } from '../i18n/mobile-i18n'

/** Why a host takes no new bot from this phone: its Bots switch, its build, or the paired desktop's. */
export type NewBotRefusal = 'bots-off' | 'update' | 'update-desktop'

/** Why this host takes no new bot from the phone; undefined when it takes one. `relaysCreate`: the
 *  route reaches its bots.create. */
export function newBotRefusal(
  bots: { enabled: boolean; takesCreate: boolean },
  relaysCreate: boolean
): NewBotRefusal | undefined {
  if (!bots.enabled) {
    return 'bots-off'
  }
  if (!bots.takesCreate) {
    return 'update'
  }
  return relaysCreate ? undefined : 'update-desktop'
}

export type ListedHostBots = {
  kind: 'listed'
  hostId: ExecutionHostId
  hostLabel: string
  /** The server's store identity when read: a different server under the same id drops these rows. */
  installationId?: string
  bots: readonly ListedBot[]
  /** The host's Hide bot workspaces: on, a bot's workspaces leave their projects. */
  hideBotCreated: boolean
  /** The host's Bot options, so the phone lists its bots as its sidebar does. */
  view: BotSidebarView
  workspaceLineage: Readonly<Record<string, WorkspaceLineage>>
  worktreeLineage: Readonly<Record<string, WorktreeLineage>>
  unseen?: Readonly<Record<string, number>>
  /** Each bot's waits still waiting, by bot id, for its row's line. */
  waits?: BotListWaits
  /** Each bot's Needs you items that aren't stale, by bot id; empty from an older host. */
  needsYou?: Readonly<Record<string, number>>
  /** When those counts next change: the list reads the host again then. */
  needsYouChangeInMs?: number
  /** Each bot home's thread links, by folder workspace id, for its row's line. */
  links?: Readonly<Record<string, readonly BotRowLineLink[]>>
  /** The host's waiting access requests, every bot's, for each row's Needs you line; absent while
   *  their read fails or the host is signed out of Orca. */
  accessRequests?: readonly ConnectorAccessRequest[]
  /** Each bot's own side chats, by bot id, for its row's line; absent from an older host. */
  ownChats?: Readonly<Record<string, readonly BotRowLineChat[]>>
  /** Each bot's work that is someone else's, which its status leaves out; absent from an older host. */
  othersWork?: Readonly<Record<string, BotOthersWork>>
  /** Absent when the host takes a new bot from this phone. */
  createRefusal?: NewBotRefusal
  /** The host makes bots from template packages (`bots.templates.v2`). */
  takesTemplates?: boolean
  /** Its groups, which list as their rooms among its bots, never as folders; absent while their read fails. */
  groups?: readonly BotGroup[]
  /** The host's word while it is down (e.g. "Disconnected"): its last-read bots stay, dimmed. */
  offline?: string
}

/** Why an un-listed server cannot show bots right now. */
export type HostBotUnreachableReason =
  | 'waiting'
  | 'disconnected'
  | 'blocked'
  | 'wsl-stopped'
  | 'wsl-unavailable'

type NamedHost = { hostId: ExecutionHostId; hostLabel: string }

/** One host's bots as the phone read them; `update-needed` is a host too old to serve them,
 *  `unreachable` a confirmed server that cannot serve bots right now, and `read-failed` an
 *  exhausted first read failure. */
export type HostBotListing =
  | ListedHostBots
  | (NamedHost & { kind: 'update-needed'; installationId?: string })
  | (NamedHost & {
      kind: 'unreachable'
      reason: HostBotUnreachableReason
      /** Known to hold no bots, so it says nothing (a gone pool pod would otherwise linger here). */
      noBots?: true
    })
  | (NamedHost & { kind: 'read-failed'; keepFoldersInProjects?: true })

/** Merges a fresh listing into the previous list, retaining groups/thread facts only for the same installation. */
export function mergeHostBotListing(
  last: HostBotListing | undefined,
  listing: HostBotListing,
  threads: boolean
): HostBotListing {
  const sameInstall =
    listing.kind === 'listed' &&
    last?.kind === 'listed' &&
    last.installationId === listing.installationId
  const kept = sameInstall ? last : null
  const groups = kept && listing.kind === 'listed' && !listing.groups ? kept.groups : undefined
  // A read without own work, or whose own-work read failed, keeps the last: a failed refresh
  // never falls back to counting everyone's work.
  const keepOwnWork = kept && listing.kind === 'listed' && !listing.ownChats
  if (!groups && !keepOwnWork && (threads || !kept?.links)) {
    return listing
  }
  const threadFacts = {
    ...(kept && !threads && kept.links ? { links: kept.links } : {}),
    ...(keepOwnWork && kept.ownChats ? { ownChats: kept.ownChats } : {}),
    ...(keepOwnWork && kept.othersWork ? { othersWork: kept.othersWork } : {})
  }
  return { ...listing, ...threadFacts, ...(groups ? { groups } : {}) }
}

/** A down server's word, as its workspace pill says it; a computer that's simply away is "Offline",
 *  the one word bots use for it everywhere. */
export function serverHostDownWord(host: MobileRelayHost, t: Translate): string | undefined {
  const health = serverHostHealth(host)
  const word =
    serverHostHealthLabel(host, t) ??
    (health === 'disconnected' ? undefined : getHostHealthBadgeLabel(health, t))
  return (
    word ?? (host.relay === 'ready' && health !== 'disconnected' ? undefined : botsOfflineWord(t))
  )
}

/** A down server is known to hold no bots when its desktop says so (an older desktop can't) and this
 *  phone's last read of it listed none. */
export function holdsNoBots(desktopCount: number | undefined, lastListed = 0): boolean {
  return desktopCount !== undefined && desktopCount === 0 && lastListed === 0
}

export function botsOfflineWord(t: Translate): string {
  return t('bots.list.offline', 'Offline')
}

export function hostBotUnreachableLine(
  reason: HostBotUnreachableReason,
  host: string,
  t: Translate
): string {
  switch (reason) {
    case 'waiting':
      return t('bots.list.waitingFor', 'Waiting for {{host}}…', { host })
    case 'blocked':
      return t('bots.list.checkOnComputer', 'Check {{host}} on your computer.', { host })
    case 'wsl-stopped':
      return t('bots.list.wslStopped', '{{host}} is stopped. Start it on your computer.', { host })
    case 'wsl-unavailable':
      return t('bots.list.wslUnavailable', '{{host}} isn’t connected. Open it on your computer.', {
        host
      })
    case 'disconnected':
      return t('bots.list.notConnected', '{{host}} isn’t connected. Check it on your computer.', {
        host
      })
  }
}

export type ShownHostBotListingsOptions = {
  confirmedServerHosts?: readonly MobileRelayHost[] | null
  hydratedServerIds?: ReadonlySet<ExecutionHostId>
  failedHostIds?: ReadonlySet<ExecutionHostId>
  relaysCreate?: boolean
  localHostLabel?: string
}

function serverUnreachableReason(host: MobileRelayHost): HostBotUnreachableReason {
  const reach = serverHostDesktopReach(host)
  if (reach === 'stopped') {
    return 'wsl-stopped'
  }
  if (reach === 'unavailable') {
    return 'wsl-unavailable'
  }
  if (host.health === 'blocked') {
    return 'blocked'
  }
  return host.health === 'connecting' ||
    host.health === 'provisioning' ||
    host.health === 'waking' ||
    host.health === 'available'
    ? 'waiting'
    : 'disconnected'
}

/** What the list shows of each host's last read: this computer first, then each server in the
 *  desktop's order. A down server keeps its last read, dimmed, while the desktop still lists the
 *  same install; confirmed un-listed servers carry their reason; unconfirmed stored hosts never
 *  produce reachability notices. */
export function shownHostBotListings(
  stored: readonly HostBotListing[],
  serverHosts: readonly MobileRelayHost[],
  t: Translate,
  options: ShownHostBotListingsOptions = {}
): HostBotListing[] {
  const { confirmedServerHosts, hydratedServerIds, failedHostIds, localHostLabel } = options
  const byHost = new Map(stored.map((l) => [l.hostId, l]))
  const storedLocal = byHost.get(LOCAL_EXECUTION_HOST_ID)
  const local: HostBotListing | undefined =
    (storedLocal && localHostLabel !== undefined
      ? { ...storedLocal, hostLabel: localHostLabel }
      : storedLocal) ??
    (failedHostIds?.has(LOCAL_EXECUTION_HOST_ID)
      ? { kind: 'read-failed', hostId: LOCAL_EXECUTION_HOST_ID, hostLabel: localHostLabel ?? '' }
      : undefined)
  const hasConfirmed = confirmedServerHosts !== null
  const listedServers = confirmedServerHosts ?? serverHosts
  const servers = listedServers.flatMap((host): HostBotListing[] => {
    const named = { hostId: host.hostId, hostLabel: host.label }
    const last = byHost.get(host.hostId)
    const kept =
      (last?.kind === 'listed' || last?.kind === 'update-needed') &&
      last.installationId !== host.installationId
        ? undefined
        : last
    if (!hasConfirmed) {
      if (kept?.kind === 'listed') {
        const down = serverHostDownWord(host, t)
        return [{ ...kept, hostLabel: host.label, ...(down ? { offline: down } : {}) }]
      }
      return []
    }
    if (host.relay === 'update-needed') {
      return [{ kind: 'update-needed', ...named }]
    }
    const down = serverHostDownWord(host, t)
    const hydrated = hydratedServerIds === undefined || hydratedServerIds.has(host.hostId)
    if (!down) {
      if (kept) {
        return [
          {
            ...kept,
            hostLabel: host.label,
            ...(kept.kind === 'listed' && !kept.createRefusal && options.relaysCreate === false
              ? { createRefusal: 'update-desktop' as const }
              : {})
          }
        ]
      }
      return hydrated && failedHostIds?.has(host.hostId)
        ? [{ kind: 'read-failed', ...named, keepFoldersInProjects: true }]
        : []
    }
    if (kept?.kind === 'listed') {
      return [{ ...kept, hostLabel: host.label, offline: down }]
    }
    if (kept) {
      return [kept]
    }
    if (!hydrated) {
      return []
    }
    const lastBots = last?.kind === 'listed' ? last.bots.length : 0
    return [
      {
        kind: 'unreachable',
        ...named,
        reason: serverUnreachableReason(host),
        ...(holdsNoBots(host.bots, lastBots) ? { noBots: true } : {})
      }
    ]
  })
  return [...(local ? [local] : []), ...servers]
}
