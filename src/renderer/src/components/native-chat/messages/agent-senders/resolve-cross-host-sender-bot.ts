import type { AgentMessageSender } from '../../../../../../shared/agent-session/journal/agent-session-message-source'
import type { Bot } from '../../../../../../shared/bot-types'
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
import { isRemovedRuntimeEnvironmentId } from '@/store/host-catalog/removed-runtime-host-rows'

const NO_LINEAGE_RECORDS: ReadonlyMap<string, Readonly<Record<string, unknown>>> = new Map()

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

export type CrossHostIndex = {
  /** Sole non-excluded ExecutionHostId per installationId, or null when ambiguous (copied profile). */
  hostByInstallationId: ReadonlyMap<string, ExecutionHostId | null>
  /** All known paired host entries (including excluded ones) keyed by lowercased host name. */
  hostsByName: ReadonlyMap<string, readonly HostNameEntry[]>
  /** All non-excluded paired host ids (caller excludes `receivingHostId` and adds `local` as needed). */
  eligiblePairedHostIds: ReadonlySet<ExecutionHostId>
}

export type BotIndex = {
  byHostAndId: ReadonlyMap<ExecutionHostId, ReadonlyMap<string, Bot>>
  byId: ReadonlyMap<string, readonly Bot[]>
  byHostAndLowerName: ReadonlyMap<ExecutionHostId, ReadonlyMap<string, Bot | null>>
}

export function buildCrossHostIndex(
  ownInstallationId: string | undefined,
  statusByEnvironmentId: ReadonlyMap<string, RuntimeEnvironmentStatus>,
  removedEnvironmentIds: ReadonlySet<string>,
  sharedEnvironmentIds: ReadonlySet<string>,
  runtimeEnvironments: readonly { id: string; name?: string | null }[]
): CrossHostIndex {
  const isExcludedEnv = (environmentId: string): boolean =>
    isRemovedRuntimeEnvironmentId(environmentId, removedEnvironmentIds) ||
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

function buildBotIndex(bots: readonly Bot[]): BotIndex {
  const byHostAndId = new Map<ExecutionHostId, Map<string, Bot>>()
  const byId = new Map<string, Bot[]>()
  const byHostAndLowerName = new Map<ExecutionHostId, Map<string, Bot | null>>()
  for (const bot of bots) {
    let hostIds = byHostAndId.get(bot.hostId)
    if (!hostIds) {
      hostIds = new Map()
      byHostAndId.set(bot.hostId, hostIds)
    }
    if (!hostIds.has(bot.id)) {
      hostIds.set(bot.id, bot)
    }
    const idList = byId.get(bot.id)
    if (idList) {
      idList.push(bot)
    } else {
      byId.set(bot.id, [bot])
    }
    const lowerName = bot.name.trim().toLowerCase()
    if (lowerName) {
      let hostNames = byHostAndLowerName.get(bot.hostId)
      if (!hostNames) {
        hostNames = new Map()
        byHostAndLowerName.set(bot.hostId, hostNames)
      }
      hostNames.set(lowerName, hostNames.has(lowerName) ? null : bot)
    }
  }
  return { byHostAndId, byId, byHostAndLowerName }
}

let cachedBotIndex: { bots: readonly Bot[]; index: BotIndex } | null = null

export function readCachedBotIndex(bots: readonly Bot[]): BotIndex {
  if (cachedBotIndex?.bots === bots) {
    return cachedBotIndex.index
  }
  const index = buildBotIndex(bots)
  cachedBotIndex = { bots, index }
  return index
}

export function resolveCrossHostSenderBotWithIndex(
  sender: AgentMessageSender | undefined,
  receivingHostId: ExecutionHostId | null,
  botIndex: BotIndex,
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
    return botIndex.byHostAndId.get(matchedHostId)?.get(sender.botId) ?? null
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
        return botIndex.byHostAndId.get(hostMatch.hostId)?.get(sender.botId) ?? null
      }
      if (hostMatch.kind === 'blocked') {
        return null
      }
    }
    const candidates = botIndex.byId.get(sender.botId)
    if (!candidates) {
      return null
    }
    let matched: Bot | null = null
    for (const bot of candidates) {
      if (
        bot.hostId !== receivingHostId &&
        (bot.hostId === LOCAL_EXECUTION_HOST_ID || index.eligiblePairedHostIds.has(bot.hostId))
      ) {
        if (matched) {
          return null
        }
        matched = bot
      }
    }
    return matched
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
  return botIndex.byHostAndLowerName.get(hostMatch.hostId)?.get(nameNeedle) ?? null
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
  return resolveCrossHostSenderBotWithIndex(
    input.sender,
    input.receivingHostId,
    readCachedBotIndex(input.bots),
    index
  )
}
