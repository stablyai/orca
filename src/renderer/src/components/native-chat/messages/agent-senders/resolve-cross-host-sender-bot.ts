import { useCallback, useSyncExternalStore } from 'react'
import { readBots, subscribeToBotCatalog } from '@/lib/bot-catalog'
import {
  readSharedBotHosts,
  subscribeSharedBotHosts
} from '@/runtime/hosts/shared-bot-hosts/shared-bot-host-catalog'
import { useAppStore } from '@/store'
import {
  appRuntimeStatusSubscriptions,
  readRuntimeStatuses,
  type RuntimeStatuses
} from '@/store/slices/runtime-status/views/runtime-status-owner'
import type { AgentMessageSender } from '../../../../../../shared/agent-session/journal/agent-session-message-source'
import type { Bot } from '../../../../../../shared/bot-types'
import type { SharedBotHostView } from '../../../../../../shared/bots/shared-bot-hosts'
import {
  LOCAL_EXECUTION_HOST_ID,
  toRuntimeExecutionHostId,
  type ExecutionHostId
} from '../../../../../../shared/execution-host/execution-host'
import {
  isRuntimeHostContactRevoked,
  lastVerifiedRuntimeStatus,
  type RuntimeEnvironmentStatus
} from '../../../../../../shared/remote-runtime/host-status/runtime-host-status'
import { normalizeMachineName } from '../../../../../../shared/remote-runtime/host-metadata/machine-name'
import {
  buildCrossStoreLineageView,
  OWN_LINEAGE_STORE_KEY
} from '../../../../../../shared/worktree/lineage/cross-store-lineage-resolution'

const NO_LINEAGE_RECORDS: ReadonlyMap<string, Readonly<Record<string, unknown>>> = new Map()
const NO_ENVIRONMENTS: readonly { id: string; name?: string | null }[] = []
const NO_REMOVED_IDS: ReadonlySet<string> = new Set()

export type CrossHostBotResolutionInput = {
  sender: AgentMessageSender | undefined
  receivingHostId: ExecutionHostId | null
  bots: readonly Bot[]
  ownInstallationId: string | undefined
  statusByEnvironmentId: ReadonlyMap<string, RuntimeEnvironmentStatus>
  removedEnvironmentIds: ReadonlySet<string>
  sharedEnvironmentIds: ReadonlySet<string>
  runtimeEnvironments: readonly { id: string; name?: string | null }[]
}

type HostNameEntry = { hostId: ExecutionHostId; excluded: boolean }

type CrossHostIndex = {
  /** Sole non-excluded ExecutionHostId per installationId, or null when ambiguous (copied profile). */
  hostByInstallationId: ReadonlyMap<string, ExecutionHostId | null>
  /** All known paired host entries (including excluded ones) keyed by lowercased host name. */
  hostsByName: ReadonlyMap<string, readonly HostNameEntry[]>
  /** All non-excluded paired host ids (caller excludes `receivingHostId` and adds `local` as needed). */
  eligiblePairedHostIds: ReadonlySet<ExecutionHostId>
}

function buildCrossHostIndex(
  ownInstallationId: string | undefined,
  statusByEnvironmentId: ReadonlyMap<string, RuntimeEnvironmentStatus>,
  removedEnvironmentIds: ReadonlySet<string>,
  sharedEnvironmentIds: ReadonlySet<string>,
  runtimeEnvironments: readonly { id: string; name?: string | null }[]
): CrossHostIndex {
  const isExcludedEnv = (environmentId: string): boolean =>
    removedEnvironmentIds.has(environmentId) ||
    sharedEnvironmentIds.has(environmentId) ||
    statusByEnvironmentId.get(environmentId)?.snapshot?.sharedHost === true ||
    isRuntimeHostContactRevoked(statusByEnvironmentId.get(environmentId))

  const view = buildCrossStoreLineageView({
    own: { installationId: ownInstallationId, crossStoreLineageByChildKey: undefined },
    statusByEnvironmentId,
    removedEnvironmentIds,
    crossStoreLineageByEnvironmentId: NO_LINEAGE_RECORDS
  })
  const hostByInstallationId = new Map<string, ExecutionHostId | null>()
  for (const [storeKey, store] of view) {
    if (!store.installationId) {
      continue
    }
    if (storeKey !== OWN_LINEAGE_STORE_KEY && isExcludedEnv(storeKey)) {
      continue
    }
    const hostId =
      storeKey === OWN_LINEAGE_STORE_KEY
        ? LOCAL_EXECUTION_HOST_ID
        : toRuntimeExecutionHostId(storeKey)
    hostByInstallationId.set(
      store.installationId,
      hostByInstallationId.has(store.installationId) ? null : hostId
    )
  }

  const pairedEnvIds = new Set<string>()
  const envNameById = new Map<string, string>()
  for (const environment of runtimeEnvironments) {
    pairedEnvIds.add(environment.id)
    const trimmed = environment.name?.trim()
    if (trimmed) {
      envNameById.set(environment.id, trimmed)
    }
  }
  for (const environmentId of statusByEnvironmentId.keys()) {
    pairedEnvIds.add(environmentId)
  }

  const hostsByName = new Map<string, HostNameEntry[]>()
  const eligiblePairedHostIds = new Set<ExecutionHostId>()
  for (const environmentId of pairedEnvIds) {
    const excluded = isExcludedEnv(environmentId)
    const hostId = toRuntimeExecutionHostId(environmentId)
    if (!excluded) {
      eligiblePairedHostIds.add(hostId)
    }
    const verifiedName = normalizeMachineName(
      lastVerifiedRuntimeStatus(statusByEnvironmentId.get(environmentId))?.machineName
    )
    const candidateName = (verifiedName || envNameById.get(environmentId) || '').toLowerCase()
    if (!candidateName) {
      continue
    }
    const list = hostsByName.get(candidateName)
    const entry: HostNameEntry = { hostId, excluded }
    if (list) {
      list.push(entry)
    } else {
      hostsByName.set(candidateName, [entry])
    }
  }

  return { hostByInstallationId, hostsByName, eligiblePairedHostIds }
}

function resolveWithIndex(
  sender: AgentMessageSender | undefined,
  receivingHostId: ExecutionHostId | null,
  bots: readonly Bot[],
  index: CrossHostIndex
): Bot | null {
  if (!sender?.bot || sender.teammate || !receivingHostId) {
    return null
  }

  // Path 1: structured botHostId + botId — never fall back to display-name matching.
  if (sender.botHostId) {
    if (!sender.botId) {
      return null
    }
    const matchedHostId = index.hostByInstallationId.get(sender.botHostId)
    if (!matchedHostId || matchedHostId === receivingHostId) {
      return null
    }
    return bots.find((bot) => bot.hostId === matchedHostId && bot.id === sender.botId) ?? null
  }

  const lookupHostByName = (
    hostName: string
  ): { kind: 'none' } | { kind: 'blocked' } | { kind: 'unique'; hostId: ExecutionHostId } => {
    const needle = hostName.trim().toLowerCase()
    if (!needle) {
      return { kind: 'none' }
    }
    const entries = index.hostsByName.get(needle)
    if (!entries || entries.length === 0) {
      return { kind: 'none' }
    }
    // If any matched host is excluded (revoked/removed/shared) or is the receiving host, fail closed.
    if (entries.length > 1 || entries.some((e) => e.excluded || e.hostId === receivingHostId)) {
      return { kind: 'blocked' }
    }
    return { kind: 'unique', hostId: entries[0].hostId }
  }

  // Path 2: partial structured (botId without botHostId) — never fall back to name matching.
  if (sender.botId) {
    if (sender.host) {
      const hostMatch = lookupHostByName(sender.host)
      if (hostMatch.kind === 'unique') {
        return (
          bots.find((bot) => bot.hostId === hostMatch.hostId && bot.id === sender.botId) ?? null
        )
      }
      if (hostMatch.kind === 'blocked') {
        return null
      }
    }
    const matches = bots.filter(
      (bot) =>
        bot.id === sender.botId &&
        bot.hostId !== receivingHostId &&
        (bot.hostId === LOCAL_EXECUTION_HOST_ID || index.eligiblePairedHostIds.has(bot.hostId))
    )
    return matches.length === 1 ? matches[0] : null
  }

  // Path 3: legacy persisted rows (no botHostId, no botId) — strict 1-to-1 host and bot name match.
  const hostNeedle = sender.host?.trim()
  const nameNeedle = sender.name?.trim().toLowerCase()
  if (!hostNeedle || !nameNeedle) {
    return null
  }
  const hostMatch = lookupHostByName(hostNeedle)
  if (hostMatch.kind !== 'unique') {
    return null
  }
  const matches = bots.filter(
    (bot) => bot.hostId === hostMatch.hostId && bot.name.trim().toLowerCase() === nameNeedle
  )
  return matches.length === 1 ? matches[0] : null
}

/** Resolves a cross-machine bot sender against the viewer's multi-host bot catalog. */
export function resolveCrossHostSenderBot(input: CrossHostBotResolutionInput): Bot | null {
  if (!input.sender?.bot || input.sender.teammate || !input.receivingHostId) {
    return null
  }
  const index = buildCrossHostIndex(
    input.ownInstallationId,
    input.statusByEnvironmentId,
    input.removedEnvironmentIds,
    input.sharedEnvironmentIds,
    input.runtimeEnvironments
  )
  return resolveWithIndex(input.sender, input.receivingHostId, input.bots, index)
}

let cachedIndex: {
  ownInstallationId: string | undefined
  statusByEnvironmentId: RuntimeStatuses
  removedEnvironmentIds: ReadonlySet<string>
  sharedHosts: readonly SharedBotHostView[]
  runtimeEnvironments: readonly { id: string; name?: string | null }[]
  index: CrossHostIndex
} | null = null

function readCachedCrossHostIndex(): CrossHostIndex {
  const state = useAppStore.getState()
  const ownInstallationId = state.ownLineageInstallationId
  const statusByEnvironmentId = readRuntimeStatuses()
  const removedEnvironmentIds = state.removedRuntimeEnvironmentIds ?? NO_REMOVED_IDS
  const sharedHosts = readSharedBotHosts()
  const runtimeEnvironments = state.runtimeEnvironments ?? NO_ENVIRONMENTS
  if (
    cachedIndex &&
    cachedIndex.ownInstallationId === ownInstallationId &&
    cachedIndex.statusByEnvironmentId === statusByEnvironmentId &&
    cachedIndex.removedEnvironmentIds === removedEnvironmentIds &&
    cachedIndex.sharedHosts === sharedHosts &&
    cachedIndex.runtimeEnvironments === runtimeEnvironments
  ) {
    return cachedIndex.index
  }
  const sharedEnvironmentIds = new Set(sharedHosts.map((host) => host.environmentId))
  const index = buildCrossHostIndex(
    ownInstallationId,
    statusByEnvironmentId,
    removedEnvironmentIds,
    sharedEnvironmentIds,
    runtimeEnvironments
  )
  cachedIndex = {
    ownInstallationId,
    statusByEnvironmentId,
    removedEnvironmentIds,
    sharedHosts,
    runtimeEnvironments,
    index
  }
  return index
}

const subscribeToNothing = (): (() => void) => () => {}
const readNoBot = (): Bot | null => null

function subscribeCrossHostSources(listener: () => void): () => void {
  const stopBots = subscribeToBotCatalog(listener)
  const stopStatuses = appRuntimeStatusSubscriptions().subscribeStatuses(listener)
  const stopShared = subscribeSharedBotHosts(listener)
  const stopStore = useAppStore.subscribe(listener)
  return () => {
    stopBots()
    stopStatuses()
    stopShared()
    stopStore()
  }
}

/** Subscribes to multi-host bot/status stores only when `enabled` is true, and commits only when the resolved Bot changes. */
export function useCrossHostSenderBot(
  sender: AgentMessageSender | undefined,
  receivingHostId: ExecutionHostId | null,
  enabled: boolean
): Bot | null {
  const read = useCallback((): Bot | null => {
    if (!enabled) {
      return null
    }
    return resolveWithIndex(sender, receivingHostId, readBots(), readCachedCrossHostIndex())
  }, [enabled, sender, receivingHostId])
  return useSyncExternalStore(
    enabled ? subscribeCrossHostSources : subscribeToNothing,
    enabled ? read : readNoBot,
    enabled ? read : readNoBot
  )
}
