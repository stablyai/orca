import { useEffect } from 'react'
import type { TuiAgent } from '#shared/agent-launch/catalog/tui-agent'
import {
  LOCAL_EXECUTION_HOST_ID,
  toRuntimeExecutionHostId
} from '#shared/execution-host/execution-host'
import { isWslHostRuntimeEnvironment } from '#shared/remote-runtime/host-catalog/runtime-environments'
import { runtimeHostContactForEntry } from '#shared/remote-runtime/host-status/runtime-host-contact'
import { chatProviderAgents } from '@/runtime/native-chat/agent-catalogs/chat-provider-agents'
import { useAppStore } from '@/store/index'
import { useAppStateViewActive } from '@/store/retained-views/app-state-view'
import { useShallow } from '@/store/shallow'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { getRuntimeAgentInventoryEnvironmentId } from '@/store/slices/agent-inventory/runtime-agent-inventory-key'
import {
  runtimeHostStatusEntry,
  type RuntimeStatuses
} from '@/store/slices/runtime-status/views/runtime-status-owner'
import { useRuntimeStatusesViewSelector } from '@/store/slices/runtime-status/views/use-runtime-status-view'
import type { AppState } from '@/store/types'
import { hostCapabilitiesFrom } from '../routing/agent-launch-route-input'
import { readChatProgram, resolveChatProgramContext } from './host-chat-program'
import { holdChatProgramFacts, useChatProgramFactsVersion } from './host-chat-program-acquisition'

/** Chat agents a paired computer is known to run: with its CLI, or only from a downloaded chat program. */
export type PairedComputerAgents = ReadonlyMap<TuiAgent, 'cli' | 'chat-only'>

export function readPairedComputerAgents(
  state: Pick<AppState, 'runtimeEnvironments' | 'runtimeDetectedAgentIds'>,
  statuses: RuntimeStatuses
): PairedComputerAgents {
  const runs = new Map<TuiAgent, 'cli' | 'chat-only'>()
  for (const { id } of state.runtimeEnvironments) {
    // Workspaces on one computer can have their own CLIs.
    const clis = Object.entries(state.runtimeDetectedAgentIds).flatMap(([key, detected]) =>
      getRuntimeAgentInventoryEnvironmentId(key) === id ? (detected ?? []) : []
    )
    const executionHostId = toRuntimeExecutionHostId(id)
    const hostCapabilities = hostCapabilitiesFrom(statuses, executionHostId)
    const host = { executionHostId, hostCapabilities }
    // A CLI counts even when its own computer doesn't list the agent for Chat.
    for (const agent of [LOCAL_EXECUTION_HOST_ID, executionHostId].flatMap((hostId) =>
      chatProviderAgents(hostId, statuses)
    )) {
      if (clis.includes(agent)) {
        runs.set(agent, 'cli')
      } else if (!runs.has(agent) && readChatProgram(statuses, agent, host, clis) === 'available') {
        runs.set(agent, 'chat-only')
      }
    }
  }
  return runs
}

/** Lists each connected paired computer's agents once, then follows what Orca knows of them. */
export function usePairedComputerAgents(active = true): PairedComputerAgents {
  useChatProgramFactsVersion()
  const listing = useAppStateViewActive() && active
  const runtimeEnvironments = useAppStoreKey('runtimeEnvironments')
  const runtimeDetectedAgentIds = useAppStoreKey('runtimeDetectedAgentIds')
  const connectedIds = useRuntimeStatusesViewSelector(
    useShallow((statuses: RuntimeStatuses) =>
      runtimeEnvironments.flatMap((environment) => {
        const entry = runtimeHostStatusEntry(statuses, environment.id)
        const live = entry && runtimeHostContactForEntry(entry).verdict === 'live'
        // Asking a WSL host could start a stopped distro.
        return listing && live && !isWslHostRuntimeEnvironment(environment) ? [environment.id] : []
      })
    )
  )
  useEffect(() => {
    const state = useAppStore.getState()
    const releases = connectedIds.map((runtimeEnvironmentId) => {
      void state.ensureRuntimeDetectedAgents(runtimeEnvironmentId)
      const context = resolveChatProgramContext(state, { kind: 'floating', runtimeEnvironmentId })
      return holdChatProgramFacts(context).release
    })
    return () => releases.forEach((release) => release())
  }, [connectedIds])
  return useRuntimeStatusesViewSelector(
    useShallow((statuses: RuntimeStatuses) =>
      readPairedComputerAgents({ runtimeEnvironments, runtimeDetectedAgentIds }, statuses)
    )
  )
}
