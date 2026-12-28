import { toast } from 'sonner'
import { getPairedWebClientEnvironmentId } from '@/app-shell/platform/paired-web-client-host'
import { translate } from '@/i18n/i18n'
import { useAppStore } from '@/store'
import type { AgentLaunchSettingsMutation } from '../../../../shared/agent-launch/choices/agent-launch-settings'
import type { GlobalSettings } from '../../../../shared/settings/global-settings-types'
import { errorMessage } from '../../../../shared/errors/error-message'
import { structuralValuesEqualInOrder } from '../../../../shared/collections/structural-value-equality'
import {
  mutateHostAgentLaunchSettings,
  type AgentLaunchSettingsOwner
} from './agent-launch-settings-transport'

const SERVER_AGENT_SETTING_KEYS = [
  'defaultTuiAgent',
  'disabledTuiAgents',
  'agentCmdOverrides',
  'agentDefaultArgs',
  'agentDefaultEnv',
  'agentLaunchChoices',
  'agentPermissionDefault',
  'agentPermissionOverrides',
  'nativeChatPermissionMode'
] as const satisfies readonly (keyof GlobalSettings)[]

let latestRefresh = 0

export function agentLaunchSettingsSaveError(error: unknown): string {
  return error instanceof Error && error.message.endsWith('_unsupported')
    ? translate(
        'settings.agents.updateHost',
        'Update this server to edit its agent launch settings.'
      )
    : translate(
        'settings.agents.saveFailed',
        'Couldn’t save agent settings. Check the host connection and try again.'
      )
}

function pairedWebServer(): AgentLaunchSettingsOwner | null {
  const state = useAppStore.getState()
  const environmentId = getPairedWebClientEnvironmentId(state)
  const environment = state.runtimeEnvironments.find((entry) => entry.id === environmentId)
  return environment
    ? {
        environmentId: environment.id,
        pairingRevision: environment.pairingRevision ?? environment.createdAt
      }
    : null
}

/** Merges only the server's keys, so an unrelated settings write can neither drop nor undo this. */
export async function refreshPairedWebAgentLaunchSettings(): Promise<void> {
  const server = pairedWebServer()
  if (!server) {
    return
  }
  const refresh = ++latestRefresh
  const saved = await window.api.settings.get()
  if (refresh !== latestRefresh || !structuralValuesEqualInOrder(server, pairedWebServer())) {
    return
  }
  useAppStore.setState((state) => {
    const current = state.settings
    const changed = SERVER_AGENT_SETTING_KEYS.filter(
      (key) => !structuralValuesEqualInOrder(current?.[key], saved[key])
    )
    return current && changed.length > 0
      ? {
          settings: { ...current, ...Object.fromEntries(changed.map((key) => [key, saved[key]])) }
        }
      : state
  })
}

/** A browser starts no agents, so its choices save on its server. False when this app keeps its own. */
export async function savePairedWebAgentLaunchSettings(
  ...mutations: AgentLaunchSettingsMutation[]
): Promise<boolean> {
  const server = pairedWebServer()
  if (!server) {
    return false
  }
  try {
    for (const mutation of mutations) {
      await mutateHostAgentLaunchSettings(server, mutation)
    }
  } catch (error) {
    throw new Error(agentLaunchSettingsSaveError(error), { cause: error })
  }
  return true
}

/** Shows a failed save itself, so the caller goes on. False when this app keeps its own choices. */
export async function trySavePairedWebAgentLaunchSettings(
  ...mutations: AgentLaunchSettingsMutation[]
): Promise<boolean> {
  try {
    return await savePairedWebAgentLaunchSettings(...mutations)
  } catch (error) {
    toast.error(errorMessage(error))
    return true
  }
}

/** For controls that show no error of their own: saves on a browser's server, else `updates` here. */
export async function saveAgentLaunchChoice(
  mutation: AgentLaunchSettingsMutation,
  updates: Partial<GlobalSettings>
): Promise<void> {
  if (!(await trySavePairedWebAgentLaunchSettings(mutation))) {
    await useAppStore.getState().updateSettings(updates)
  }
}
