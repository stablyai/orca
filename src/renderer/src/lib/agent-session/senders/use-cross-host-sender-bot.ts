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
import type { AgentMessageSender } from '../../../../../shared/agent-session/journal/agent-session-message-source'
import type { Bot } from '../../../../../shared/bot-types'
import type { SharedBotHostView } from '../../../../../shared/bots/shared-with-me/shared-bot-hosts'
import type { ExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import {
  buildCrossHostIndex,
  readCachedBotIndex,
  resolveCrossHostSenderBotWithIndex,
  type CrossHostIndex
} from './resolve-cross-host-sender-bot'
import { subscribeToNothing } from '#shared/collections/subscribe-to-nothing'

const NO_ENVIRONMENTS: readonly { id: string; name?: string | null }[] = []
const NO_REMOVED_IDS: ReadonlySet<string> = new Set()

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

const readNoBot = (): Bot | null => null
const hubListeners = new Set<() => void>()
let stopHub: (() => void) | null = null

function notifyHub(): void {
  for (const listener of hubListeners) {
    listener()
  }
}

function subscribeCrossHostSources(listener: () => void): () => void {
  hubListeners.add(listener)
  if (hubListeners.size === 1) {
    let prevOwn = useAppStore.getState().ownLineageInstallationId
    let prevRemoved = useAppStore.getState().removedRuntimeEnvironmentIds
    let prevEnvs = useAppStore.getState().runtimeEnvironments
    const stopBots = subscribeToBotCatalog(notifyHub)
    const stopStatuses = appRuntimeStatusSubscriptions().subscribeStatuses(notifyHub)
    const stopShared = subscribeSharedBotHosts(notifyHub)
    const stopStore = useAppStore.subscribe((state) => {
      if (
        state.ownLineageInstallationId === prevOwn &&
        state.removedRuntimeEnvironmentIds === prevRemoved &&
        state.runtimeEnvironments === prevEnvs
      ) {
        return
      }
      prevOwn = state.ownLineageInstallationId
      prevRemoved = state.removedRuntimeEnvironmentIds
      prevEnvs = state.runtimeEnvironments
      notifyHub()
    })
    stopHub = () => {
      stopBots()
      stopStatuses()
      stopShared()
      stopStore()
    }
  }
  return () => {
    hubListeners.delete(listener)
    if (hubListeners.size === 0 && stopHub) {
      stopHub()
      stopHub = null
    }
  }
}

/** Subscribes via one shared hub only when `enabled` is true, and commits only when the resolved Bot changes. */
export function useCrossHostSenderBot(
  sender: AgentMessageSender | undefined,
  receivingHostId: ExecutionHostId | null,
  enabled: boolean
): Bot | null {
  const read = useCallback((): Bot | null => {
    if (!enabled) {
      return null
    }
    return resolveCrossHostSenderBotWithIndex(
      sender,
      receivingHostId,
      readCachedBotIndex(readBots()),
      readCachedCrossHostIndex()
    )
  }, [enabled, sender, receivingHostId])
  return useSyncExternalStore(
    enabled ? subscribeCrossHostSources : subscribeToNothing,
    enabled ? read : readNoBot,
    enabled ? read : readNoBot
  )
}
