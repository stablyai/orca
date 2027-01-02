import { LOCAL_EXECUTION_HOST_ID } from '#shared/execution-host/execution-host'
import type { GlobalSettings } from '#shared/settings/global-settings-types'
import type { AgentDefaultSurface } from '#shared/native-chat/settings/native-chat-appearance-settings'
import {
  buildNativeChatProviderUpdate,
  normalizeAgentDefaultSurface,
  normalizeNativeChatProviderChoices
} from '#shared/native-chat/settings/native-chat-providers'
import { nativeChatPreferenceFor } from '#shared/agent-launch/choices/structured-native-chat-launch-route'
import type { TuiAgent } from '#shared/agent-launch/catalog/tui-agent'
import { isTuiAgent } from '#shared/agent-launch/catalog/tui-agent-config'
import { isTuiAgentEnabled } from '#shared/agent-launch/catalog/tui-agent-selection'
import { chatProviderAgents } from '@/runtime/native-chat/agent-catalogs/chat-provider-agents'
import { useAppStore } from '../../../store/index'
import { readNativeDetectedAgents } from '@/store/slices/agent-inventory/local-detected-agent-store-state'
import { readRuntimeStatuses } from '@/store/slices/runtime-status/views/runtime-status-owner'
import { readChatProgram, resolveChatProgramContext } from './inventory/host-chat-program'
import {
  readPairedComputerAgents,
  type PairedComputerAgents
} from './inventory/paired-computer-agents'
import { createAgentSettingsUpdateQueue } from './agent-settings-update-queue'

// Serialize the default and shared-map writes so rapid flips cannot overwrite each other.
const enqueueProviderUpdate = createAgentSettingsUpdateQueue()

type SettingsWriter = {
  fallbackSettings: GlobalSettings
  updateSettings: (updates: Partial<GlobalSettings>) => void | Promise<void>
}

type SurfaceFacts = {
  cliDetected: boolean | null
  chatProgramHere: boolean
  paired: PairedComputerAgents
}

/** Whether this computer itself offers the agent's Chat | CLI choice. */
export const agentChoiceHere = (agent: TuiAgent, settings: GlobalSettings): boolean =>
  chatProviderAgents(LOCAL_EXECUTION_HOST_ID, undefined).includes(agent) &&
  isTuiAgentEnabled(agent, settings.disabledTuiAgents)

/** The one rule for what an agent can be set to; no Chat anywhere means no choice to make. */
function selectableSurfaces(
  agent: TuiAgent,
  settings: GlobalSettings,
  { cliDetected, chatProgramHere, paired }: SurfaceFacts
) {
  const here = agentChoiceHere(agent, settings)
  const pairedOnly = !here && paired.has(`chat:${agent}`)
  return {
    chat: here || pairedOnly,
    // A paired-only agent needs a CLI someone found; one offered here keeps CLI until it is known missing.
    cli:
      paired.has(`cli:${agent}`) ||
      (pairedOnly ? cliDetected === true : !chatProgramHere || cliDetected !== false)
  }
}

/** The rule against what is known right now, for acting on a click. */
function canOpenAgentsAs(surface: AgentDefaultSurface, settings: GlobalSettings) {
  const [state, statuses] = [useAppStore.getState(), readRuntimeStatuses()]
  const paired = readPairedComputerAgents(state, statuses)
  const detected = readNativeDetectedAgents(state)
  const context = resolveChatProgramContext(state, { kind: 'floating' })
  return (agent: TuiAgent): boolean => {
    const { chat, cli } = selectableSurfaces(agent, settings, {
      cliDetected: detected && detected.includes(agent),
      chatProgramHere: readChatProgram(statuses, agent, context, detected) === 'available',
      paired
    })
    return chat && (surface === 'chat' || cli)
  }
}

/** Agents set for themselves to the other surface, among those that can be set to this one. */
export function agentsKeepingOwnSurface(
  settings: GlobalSettings,
  surface: AgentDefaultSurface
): TuiAgent[] {
  const choices = normalizeNativeChatProviderChoices(settings.nativeChatProviders)
  const here = chatProviderAgents(LOCAL_EXECUTION_HOST_ID, undefined)
  return [...new Set([...here, ...Object.keys(choices).filter(isTuiAgent)])]
    .filter((agent) => choices[agent] === (surface !== 'chat'))
    .filter(canOpenAgentsAs(surface, settings))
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
      for (const agent of agents.filter(canOpenAgentsAs(surface, latest))) {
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
    buildUpdate: (latest) =>
      canOpenAgentsAs(on ? 'chat' : 'terminal', latest)(agent)
        ? buildNativeChatProviderUpdate(latest, agent, on)
        : {}
  })
}

export type AgentOpensAs = {
  value: 'chat' | 'cli'
  /** Chat runs from a downloaded program and no paired computer has the CLI: no terminal to open. */
  cliMissing: boolean
  /** Turned off here with no Chat on a paired computer, so the choice decides nothing. */
  disabled?: boolean
  onChange: (value: 'chat' | 'cli') => void
}

// This computer's preference also routes paired-host launches, independently of local inventory.
export function buildAgentOpensAs({
  agent,
  settings,
  updateSettings,
  includeDisabled = false,
  ...facts
}: SurfaceFacts & {
  agent: TuiAgent
  settings: GlobalSettings
  updateSettings: (updates: Partial<GlobalSettings>) => void | Promise<void>
  /** Keep the choice for a turned-off agent so its row can show it grayed out. */
  includeDisabled?: boolean
}): AgentOpensAs | undefined {
  const { chat, cli } = selectableSurfaces(agent, settings, facts)
  const listedHere = chatProviderAgents(LOCAL_EXECUTION_HOST_ID, undefined).includes(agent)
  if (!chat && !(includeDisabled && listedHere)) {
    return undefined
  }
  return {
    value: nativeChatPreferenceFor(settings, agent) ? 'chat' : 'cli',
    cliMissing: !cli,
    disabled: !chat,
    onChange: (value) =>
      void saveNativeChatProviderChoice({
        agent,
        on: value === 'chat',
        fallbackSettings: settings,
        updateSettings
      })
  }
}
