import { toast } from 'sonner'
import { getPairedWebClientEnvironmentId } from '@/app-shell/platform/paired-web-client-host'
import { translate } from '@/i18n/i18n'
import { useAppStore } from '@/store'
import type { AgentLaunchSettingsMutation } from '../../../../shared/agent-launch/choices/agent-launch-settings'
import type { GlobalSettings } from '../../../../shared/settings/global-settings-types'
import { errorMessage } from '../../../../shared/errors/error-message'
import { mutateHostAgentLaunchSettings } from './agent-launch-settings-transport'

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

/** A browser starts no agents, so its choices save on its server. False when this app keeps its own. */
export async function savePairedWebAgentLaunchSettings(
  ...mutations: AgentLaunchSettingsMutation[]
): Promise<boolean> {
  const state = useAppStore.getState()
  const environmentId = getPairedWebClientEnvironmentId(state)
  const environment = state.runtimeEnvironments.find((entry) => entry.id === environmentId)
  if (!environment) {
    return false
  }
  const owner = {
    environmentId: environment.id,
    pairingRevision: environment.pairingRevision ?? environment.createdAt
  }
  try {
    for (const mutation of mutations) {
      await mutateHostAgentLaunchSettings(owner, mutation)
    }
  } catch (error) {
    throw new Error(agentLaunchSettingsSaveError(error), { cause: error })
  }
  return true
}

/** For controls that show no error of their own: saves on a browser's server, else `updates` here. */
export async function saveAgentLaunchChoice(
  mutation: AgentLaunchSettingsMutation,
  updates: Partial<GlobalSettings>
): Promise<void> {
  try {
    if (!(await savePairedWebAgentLaunchSettings(mutation))) {
      await useAppStore.getState().updateSettings(updates)
    }
  } catch (error) {
    toast.error(errorMessage(error))
  }
}
