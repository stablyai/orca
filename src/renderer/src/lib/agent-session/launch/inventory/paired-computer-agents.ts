import { useEffect, useRef } from 'react'
import type { TuiAgent } from '#shared/agent-launch/catalog/tui-agent'
import { isWslHostRuntimeEnvironment } from '#shared/remote-runtime/host-catalog/runtime-environments'
import { runtimeHostContactForEntry } from '#shared/remote-runtime/host-status/runtime-host-contact'
import { chatProviderAgents } from '@/runtime/native-chat/agent-catalogs/chat-provider-agents'
import { readHostStructuredAgentAvailability } from '@/runtime/native-chat/agent-catalogs/host-structured-agent-availability'
import { useAppStore } from '@/store/index'
import { useAppStateView, useAppStateViewActive } from '@/store/retained-views/app-state-view'
import { useShallow } from '@/store/shallow'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import {
  runtimeHostStatusEntry,
  type RuntimeStatuses
} from '@/store/slices/runtime-status/views/runtime-status-owner'
import { useRuntimeStatusesViewSelector } from '@/store/slices/runtime-status/views/use-runtime-status-view'
import type { AppState } from '@/store/types'
import { agentLaunchRouteStoreFor } from '../routing/agent-launch-route-input'
import { readAgentLaunchChoice, resolveChatProgramContext } from './host-chat-program'
import { holdChatProgramFacts } from './host-chat-program-acquisition'

/** What some paired computer is known to open; a CLI there is no proof of Chat. */
type PairedSurface = `${'chat' | 'cli'}:${TuiAgent}`
export type PairedComputerAgents = ReadonlySet<PairedSurface>

const onComputer = (runtimeEnvironmentId: string) =>
  ({ kind: 'floating', runtimeEnvironmentId }) as const

export function readPairedComputerAgents(
  state: AppState,
  statuses: RuntimeStatuses
): PairedComputerAgents {
  const opens = new Set<PairedSurface>()
  // Holds paired computers only, with a list per workspace that has its own CLIs.
  for (const detected of Object.values(state.runtimeDetectedAgentIds)) {
    detected?.forEach((agent) => opens.add(`cli:${agent}`))
  }
  const store = agentLaunchRouteStoreFor(state, statuses)
  for (const { id } of state.runtimeEnvironments) {
    const clis = state.runtimeDetectedAgentIds[id] ?? null
    const scope = onComputer(id)
    const host = resolveChatProgramContext(store, scope)
    const { executionHostId, runtimeId, pairingRevision } = host
    const health = readHostStructuredAgentAvailability(executionHostId, runtimeId, pairingRevision)
    for (const agent of chatProviderAgents(executionHostId, statuses)) {
      const { program, chatEligibility } = readAgentLaunchChoice(store, agent, scope, clis, 'chat')
      const refused = health.state === 'received' && health.byAgent.get(agent)?.state === 'refused'
      // A chat still to be downloaded counts only for an agent that computer has.
      const runs = program === 'available' || (program === 'installable' && clis?.includes(agent))
      if (runs && !refused && chatEligibility === 'opens') {
        opens.add(`chat:${agent}`)
      }
    }
  }
  return opens
}

function follow(id: string): () => void {
  const state = useAppStore.getState()
  void state.ensureRuntimeDetectedAgents(id)
  return holdChatProgramFacts(resolveChatProgramContext(state, onComputer(id))).release
}

/** Follows each connected paired computer while shown; callers also hold `useChatProgramFacts`, which re-renders them on chat facts. */
export function usePairedComputerAgents(active = true): PairedComputerAgents {
  const view = useAppStateView()
  const listing = useAppStateViewActive() && active
  const runtimeEnvironments = useAppStoreKey('runtimeEnvironments')
  useAppStoreKey('runtimeDetectedAgentIds')
  const wanted = useRuntimeStatusesViewSelector(
    useShallow((statuses: RuntimeStatuses) => {
      const idByRevision = new Map<string, string>()
      const store = agentLaunchRouteStoreFor(view.getState(), statuses)
      for (const { id, orcadDeployment } of listing ? runtimeEnvironments : []) {
        const contact = runtimeHostContactForEntry(runtimeHostStatusEntry(statuses, id))
        // Asking a WSL host could start a stopped distro.
        if (contact.verdict === 'live' && !isWslHostRuntimeEnvironment({ orcadDeployment })) {
          idByRevision.set(resolveChatProgramContext(store, onComputer(id)).revision, id)
        }
      }
      return idByRevision
    })
  )
  // One lease per computer and revision, so one computer changing never asks the others again.
  const held = useRef(new Map<string, () => void>())
  useEffect(() => {
    const before = held.current
    held.current = new Map(
      [...wanted].map(([revision, id]) => [revision, before.get(revision) ?? follow(id)])
    )
    before.forEach((release, revision) => wanted.has(revision) || release())
  }, [wanted])
  useEffect(
    () => () => {
      held.current.forEach((release) => release())
      held.current = new Map()
    },
    []
  )
  return useRuntimeStatusesViewSelector(
    useShallow((statuses: RuntimeStatuses) =>
      active ? readPairedComputerAgents(view.getState(), statuses) : new Set()
    )
  )
}
