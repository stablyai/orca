import { useAppStoreKey } from '@/store/use-app-store-keys'
import { useRuntimeStatusesViewSelector } from '@/store/slices/runtime-status/views/use-runtime-status-view'
import { readRuntimeStatuses } from '@/store/slices/runtime-status/views/runtime-status-owner'
import { getRuntimeAgentInventoryEnvironmentId } from '@/store/slices/agent-inventory/runtime-agent-inventory-key'
import { useShallow } from '@/store/shallow'
import { recomputeOn } from '@/lib/recompute-on'
import type { AppState } from '@/store/types'
import {
  LOCAL_EXECUTION_HOST_ID,
  toRuntimeExecutionHostId
} from '#shared/execution-host/execution-host'
import type { GlobalSettings } from '#shared/settings/global-settings-types'
import type { AgentDefaultSurface } from '#shared/native-chat/settings/native-chat-appearance-settings'
import {
  buildNativeChatProviderUpdate,
  normalizeAgentDefaultSurface,
  normalizeNativeChatProviderChoices
} from '#shared/native-chat/settings/native-chat-providers'
import { nativeChatPreferenceFor } from '#shared/agent-launch/choices/structured-native-chat-launch-route'
import type { TuiAgent } from '#shared/agent-launch/catalog/tui-agent'
import { isTuiAgentEnabled } from '#shared/agent-launch/catalog/tui-agent-selection'
import { chatProviderAgents } from '@/runtime/native-chat/agent-catalogs/chat-provider-agents'
import { useAppStore } from '../../../store/index'
import { createAgentSettingsUpdateQueue } from './agent-settings-update-queue'

// Serialize the default and shared-map writes so rapid flips cannot overwrite each other.
const enqueueProviderUpdate = createAgentSettingsUpdateQueue()

type SettingsWriter = {
  fallbackSettings: GlobalSettings
  updateSettings: (updates: Partial<GlobalSettings>) => void | Promise<void>
}

type PairedSurface = 'chat-only' | 'choice'
type PairedChatAgents = ReadonlyMap<TuiAgent, PairedSurface>

function pairedChatAgents(
  state: Pick<AppState, 'runtimeEnvironments' | 'runtimeDetectedAgentIds'>,
  statuses: ReturnType<typeof readRuntimeStatuses>
): PairedChatAgents {
  const hosts = new Set(state.runtimeEnvironments.map(({ id }) => id))
  const agents = new Map<TuiAgent, PairedSurface>()
  // The preference applies across hosts. An unprobed host may still provide a CLI.
  for (const id of hosts) {
    const unprobed = state.runtimeDetectedAgentIds[id] == null
    for (const agent of chatProviderAgents(toRuntimeExecutionHostId(id), statuses)) {
      agents.set(agent, unprobed ? 'choice' : (agents.get(agent) ?? 'chat-only'))
    }
  }
  // Include workspace inventories: their CLIs can differ from the host default.
  for (const [key, detected] of Object.entries(state.runtimeDetectedAgentIds)) {
    if (!detected || !hosts.has(getRuntimeAgentInventoryEnvironmentId(key))) {
      continue
    }
    for (const agent of detected) {
      if (agents.has(agent)) {
        agents.set(agent, 'choice')
      }
    }
  }
  return agents
}

export function usePairedChatAgents(hostAgentsVersion: number): PairedChatAgents {
  const runtimeEnvironments = useAppStoreKey('runtimeEnvironments')
  const runtimeDetectedAgentIds = useAppStoreKey('runtimeDetectedAgentIds')
  return useRuntimeStatusesViewSelector(
    useShallow((statuses: ReturnType<typeof readRuntimeStatuses>) =>
      recomputeOn([hostAgentsVersion], () =>
        pairedChatAgents({ runtimeEnvironments, runtimeDetectedAgentIds }, statuses)
      )
    )
  )
}

/** Agents set for themselves to the other surface, among those whose row offers Chat | CLI. */
export function agentsKeepingOwnSurface(
  settings: GlobalSettings,
  surface: AgentDefaultSurface
): TuiAgent[] {
  const choices = normalizeNativeChatProviderChoices(settings.nativeChatProviders)
  const paired = pairedChatAgents(useAppStore.getState(), readRuntimeStatuses())
  const agents = new Set([
    ...chatProviderAgents(LOCAL_EXECUTION_HOST_ID, undefined),
    ...paired.keys()
  ])
  return [...agents].filter(
    (agent) =>
      (paired.has(agent) || isTuiAgentEnabled(agent, settings.disabledTuiAgents)) &&
      typeof choices[agent] === 'boolean' &&
      choices[agent] !== (surface === 'chat')
  )
}

export function saveAgentDefaultSurface({
  surface,
  ...writer
}: SettingsWriter & { surface: AgentDefaultSurface }): Promise<void> {
  return enqueueProviderUpdate({
    getSettings: () => useAppStore.getState().settings,
    ...writer,
    buildUpdate: () => ({ agentDefaultSurface: surface })
  })
}

/** Drops these agents' own choices so they follow the default, unless the default moved since. */
export function followAgentDefaultSurface({
  agents,
  surface,
  ...writer
}: SettingsWriter & { agents: readonly TuiAgent[]; surface: AgentDefaultSurface }): Promise<void> {
  return enqueueProviderUpdate({
    getSettings: () => useAppStore.getState().settings,
    ...writer,
    buildUpdate: (latest) => {
      if (normalizeAgentDefaultSurface(latest.agentDefaultSurface) !== surface) {
        return {}
      }
      const choices = normalizeNativeChatProviderChoices(latest.nativeChatProviders)
      for (const agent of agents) {
        delete choices[agent]
      }
      return { nativeChatProviders: choices }
    }
  })
}

function saveNativeChatProviderChoice({
  agent,
  on,
  fallbackSettings,
  updateSettings
}: {
  agent: TuiAgent
  on: boolean
  fallbackSettings: GlobalSettings
  updateSettings: (updates: Partial<GlobalSettings>) => void | Promise<void>
}): Promise<void> {
  return enqueueProviderUpdate({
    getSettings: () => useAppStore.getState().settings,
    fallbackSettings,
    updateSettings,
    buildUpdate: (latest) => buildNativeChatProviderUpdate(latest, agent, on)
  })
}

export type AgentOpensAs = {
  value: 'chat' | 'cli'
  disabled?: boolean
  /** No known launch target offers a CLI for this chat agent. */
  cliMissing: boolean
  onChange: (value: 'chat' | 'cli') => void
}

// This computer's preference also routes paired-host launches, independently of local inventory.
export function buildAgentOpensAs({
  agent,
  cliDetected,
  chatProgramHere,
  settings,
  updateSettings,
  pairedAgents,
  includeDisabled = false
}: {
  agent: TuiAgent
  cliDetected: boolean | null
  chatProgramHere: boolean
  settings: GlobalSettings
  updateSettings: (updates: Partial<GlobalSettings>) => void | Promise<void>
  pairedAgents: PairedChatAgents
  /** Keep the choice for a turned-off agent so its row can show it grayed out. */
  includeDisabled?: boolean
}): AgentOpensAs | undefined {
  const paired = pairedAgents.get(agent)
  const localEnabled = isTuiAgentEnabled(agent, settings.disabledTuiAgents)
  const offered =
    paired !== undefined ||
    (chatProviderAgents(LOCAL_EXECUTION_HOST_ID, undefined).includes(agent) &&
      (includeDisabled || localEnabled))
  if (!offered) {
    return undefined
  }
  return {
    value: nativeChatPreferenceFor(settings, agent) ? 'chat' : 'cli',
    disabled: !paired && !localEnabled,
    cliMissing: paired
      ? paired === 'chat-only' && (!localEnabled || cliDetected === false)
      : chatProgramHere && cliDetected === false,
    onChange: (value) =>
      void saveNativeChatProviderChoice({
        agent,
        on: value === 'chat',
        fallbackSettings: settings,
        updateSettings
      })
  }
}
