import { useCallback, useMemo, useRef, useSyncExternalStore } from 'react'
import { useBots } from '@/lib/bot-catalog'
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

/** Resolves a cross-machine bot sender against the viewer's multi-host bot catalog. */
export function resolveCrossHostSenderBot({
  sender,
  receivingHostId,
  bots,
  ownInstallationId,
  statusByEnvironmentId,
  removedEnvironmentIds,
  sharedEnvironmentIds,
  runtimeEnvironments
}: CrossHostBotResolutionInput): Bot | null {
  if (!sender?.bot) {
    return null
  }

  const isExcludedEnv = (environmentId: string): boolean =>
    removedEnvironmentIds.has(environmentId) ||
    sharedEnvironmentIds.has(environmentId) ||
    statusByEnvironmentId.get(environmentId)?.snapshot?.sharedHost === true ||
    isRuntimeHostContactRevoked(statusByEnvironmentId.get(environmentId))

  // Path 1: structured botHostId + botId — never fall back to display-name matching.
  if (sender.botHostId) {
    if (!sender.botId) {
      return null
    }
    const view = buildCrossStoreLineageView({
      own: { installationId: ownInstallationId, crossStoreLineageByChildKey: undefined },
      statusByEnvironmentId,
      removedEnvironmentIds,
      crossStoreLineageByEnvironmentId: NO_LINEAGE_RECORDS
    })
    const matchedStoreKeys: string[] = []
    for (const [storeKey, store] of view) {
      if (storeKey !== OWN_LINEAGE_STORE_KEY && isExcludedEnv(storeKey)) {
        continue
      }
      if (store.installationId === sender.botHostId) {
        matchedStoreKeys.push(storeKey)
      }
    }
    if (matchedStoreKeys.length !== 1) {
      return null
    }
    const matchedHostId =
      matchedStoreKeys[0] === OWN_LINEAGE_STORE_KEY
        ? LOCAL_EXECUTION_HOST_ID
        : toRuntimeExecutionHostId(matchedStoreKeys[0])
    if (matchedHostId === receivingHostId) {
      return null
    }
    return bots.find((bot) => bot.hostId === matchedHostId && bot.id === sender.botId) ?? null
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

  const eligibleHostIds = new Set<ExecutionHostId>()
  if (receivingHostId !== LOCAL_EXECUTION_HOST_ID) {
    eligibleHostIds.add(LOCAL_EXECUTION_HOST_ID)
  }
  for (const environmentId of pairedEnvIds) {
    if (isExcludedEnv(environmentId)) {
      continue
    }
    const hostId = toRuntimeExecutionHostId(environmentId)
    if (hostId !== receivingHostId) {
      eligibleHostIds.add(hostId)
    }
  }

  const matchHostsByName = (hostName: string): ExecutionHostId[] => {
    const needle = hostName.trim().toLowerCase()
    if (!needle) {
      return []
    }
    const matched: ExecutionHostId[] = []
    for (const environmentId of pairedEnvIds) {
      if (isExcludedEnv(environmentId)) {
        continue
      }
      const hostId = toRuntimeExecutionHostId(environmentId)
      if (hostId === receivingHostId) {
        continue
      }
      const verifiedName = normalizeMachineName(
        lastVerifiedRuntimeStatus(statusByEnvironmentId.get(environmentId))?.machineName
      )
      const candidateName = verifiedName || envNameById.get(environmentId) || ''
      if (candidateName.toLowerCase() === needle) {
        matched.push(hostId)
      }
    }
    return matched
  }

  // Path 2: partial structured (botId without botHostId) — never fall back to name matching.
  if (sender.botId) {
    if (sender.host) {
      const matchedHosts = matchHostsByName(sender.host)
      if (matchedHosts.length === 1) {
        return bots.find((bot) => bot.hostId === matchedHosts[0] && bot.id === sender.botId) ?? null
      }
      if (matchedHosts.length > 1) {
        return null
      }
    }
    const matches = bots.filter((bot) => eligibleHostIds.has(bot.hostId) && bot.id === sender.botId)
    return matches.length === 1 ? matches[0] : null
  }

  // Path 3: legacy persisted rows (no botHostId, no botId) — strict 1-to-1 host and bot name match.
  const hostNeedle = sender.host?.trim()
  const nameNeedle = sender.name?.trim().toLowerCase()
  if (!hostNeedle || !nameNeedle) {
    return null
  }
  const matchedHosts = matchHostsByName(hostNeedle)
  if (matchedHosts.length !== 1) {
    return null
  }
  const matches = bots.filter(
    (bot) => bot.hostId === matchedHosts[0] && bot.name.trim().toLowerCase() === nameNeedle
  )
  return matches.length === 1 ? matches[0] : null
}

const subscribeToNothing = (): (() => void) => () => {}
const NO_STATUSES: RuntimeStatuses = new Map()
const NO_SHARED_HOSTS: readonly SharedBotHostView[] = []
const NO_ENVIRONMENTS: readonly { id: string; name?: string | null }[] = []
const NO_REMOVED_IDS: ReadonlySet<string> = new Set()

type CrossHostStoreInputs = {
  ownLineageInstallationId: string | undefined
  runtimeEnvironments: readonly { id: string; name?: string | null }[]
  removedRuntimeEnvironmentIds: ReadonlySet<string>
}

const EMPTY_STORE_INPUTS: CrossHostStoreInputs = {
  ownLineageInstallationId: undefined,
  runtimeEnvironments: NO_ENVIRONMENTS,
  removedRuntimeEnvironmentIds: NO_REMOVED_IDS
}

const subscribeRuntimeStatuses = (listener: () => void): (() => void) =>
  appRuntimeStatusSubscriptions().subscribeStatuses(listener)
const readNoStatuses = (): RuntimeStatuses => NO_STATUSES
const readNoSharedHosts = (): readonly SharedBotHostView[] => NO_SHARED_HOSTS

function useCrossHostStoreInputs(enabled: boolean): CrossHostStoreInputs {
  const cachedRef = useRef<CrossHostStoreInputs>(EMPTY_STORE_INPUTS)
  const read = useCallback((): CrossHostStoreInputs => {
    if (!enabled) {
      return EMPTY_STORE_INPUTS
    }
    const state = useAppStore.getState()
    const ownLineageInstallationId = state.ownLineageInstallationId
    const runtimeEnvironments = state.runtimeEnvironments ?? NO_ENVIRONMENTS
    const removedRuntimeEnvironmentIds = state.removedRuntimeEnvironmentIds ?? NO_REMOVED_IDS
    const prev = cachedRef.current
    if (
      prev.ownLineageInstallationId === ownLineageInstallationId &&
      prev.runtimeEnvironments === runtimeEnvironments &&
      prev.removedRuntimeEnvironmentIds === removedRuntimeEnvironmentIds
    ) {
      return prev
    }
    const next: CrossHostStoreInputs = {
      ownLineageInstallationId,
      runtimeEnvironments,
      removedRuntimeEnvironmentIds
    }
    cachedRef.current = next
    return next
  }, [enabled])
  return useSyncExternalStore(enabled ? useAppStore.subscribe : subscribeToNothing, read, read)
}

/** Subscribes to multi-host bot/status stores only when `enabled` is true (cross-host bot mail). */
export function useCrossHostSenderBot(
  sender: AgentMessageSender | undefined,
  receivingHostId: ExecutionHostId | null,
  enabled: boolean
): Bot | null {
  const bots = useBots(enabled)
  const statusByEnvironmentId = useSyncExternalStore(
    enabled ? subscribeRuntimeStatuses : subscribeToNothing,
    enabled ? readRuntimeStatuses : readNoStatuses,
    enabled ? readRuntimeStatuses : readNoStatuses
  )
  const sharedHosts = useSyncExternalStore(
    enabled ? subscribeSharedBotHosts : subscribeToNothing,
    enabled ? readSharedBotHosts : readNoSharedHosts,
    enabled ? readSharedBotHosts : readNoSharedHosts
  )
  const { ownLineageInstallationId, runtimeEnvironments, removedRuntimeEnvironmentIds } =
    useCrossHostStoreInputs(enabled)

  return useMemo(() => {
    if (!enabled) {
      return null
    }
    const sharedEnvironmentIds = new Set(sharedHosts.map((host) => host.environmentId))
    return resolveCrossHostSenderBot({
      sender,
      receivingHostId,
      bots,
      ownInstallationId: ownLineageInstallationId,
      statusByEnvironmentId,
      removedEnvironmentIds: removedRuntimeEnvironmentIds,
      sharedEnvironmentIds,
      runtimeEnvironments
    })
  }, [
    enabled,
    sender,
    receivingHostId,
    bots,
    ownLineageInstallationId,
    statusByEnvironmentId,
    removedRuntimeEnvironmentIds,
    sharedHosts,
    runtimeEnvironments
  ])
}
