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
import { isTuiAgentEnabled } from '#shared/agent-launch/catalog/tui-agent-selection'
import { chatProviderAgents } from '@/runtime/native-chat/agent-catalogs/chat-provider-agents'
import { useAppStore } from '../../../store/index'
import { readRuntimeStatuses } from '@/store/slices/runtime-status/views/runtime-status-owner'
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

/** Agents set for themselves to the other surface, among those whose row offers Chat | CLI. */
export function agentsKeepingOwnSurface(
  settings: GlobalSettings,
  surface: AgentDefaultSurface
): TuiAgent[] {
  const choices = normalizeNativeChatProviderChoices(settings.nativeChatProviders)
  const paired = readPairedComputerAgents(useAppStore.getState(), readRuntimeStatuses())
  const here = chatProviderAgents(LOCAL_EXECUTION_HOST_ID, undefined)
  return [...new Set([...here, ...paired.keys()])].filter(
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
  /** Chat runs from a downloaded program and no paired computer has the CLI: no terminal to open. */
  cliMissing: boolean
  /** Turned off here and on no paired computer, so the choice decides nothing. */
  disabled?: boolean
  onChange: (value: 'chat' | 'cli') => void
}

// This computer's preference also routes paired-host launches, independently of local inventory.
export function buildAgentOpensAs({
  agent,
  cliDetected,
  chatProgramHere,
  paired,
  settings,
  updateSettings,
  includeDisabled = false
}: {
  agent: TuiAgent
  cliDetected: boolean | null
  chatProgramHere: boolean
  paired: PairedComputerAgents
  settings: GlobalSettings
  updateSettings: (updates: Partial<GlobalSettings>) => void | Promise<void>
  /** Keep the choice for a turned-off agent so its row can show it grayed out. */
  includeDisabled?: boolean
}): AgentOpensAs | undefined {
  const onPaired = paired.get(agent)
  const disabled = !onPaired && !isTuiAgentEnabled(agent, settings.disabledTuiAgents)
  const offered =
    onPaired !== undefined ||
    (chatProviderAgents(LOCAL_EXECUTION_HOST_ID, undefined).includes(agent) &&
      (includeDisabled || !disabled))
  if (!offered) {
    return undefined
  }
  return {
    value: nativeChatPreferenceFor(settings, agent) ? 'chat' : 'cli',
    cliMissing:
      onPaired !== 'cli' && cliDetected === false && (chatProgramHere || onPaired === 'chat-only'),
    disabled,
    onChange: (value) =>
      void saveNativeChatProviderChoice({
        agent,
        on: value === 'chat',
        fallbackSettings: settings,
        updateSettings
      })
  }
}
