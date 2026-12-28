import { useCallback } from 'react'
import { toast } from 'sonner'
import { mutateHostAgentLaunchSettings } from '@/runtime/agent-launch-settings/agent-launch-settings-transport'
import {
  agentLaunchSettingsSaveError,
  saveAgentLaunchChoice
} from '@/runtime/agent-launch-settings/paired-web-agent-launch-settings'
import type { useAgentMenuObservation } from '@/components/agent/launch-menu/use-new-tab-agent-menu-rows'
import { parseExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import { buildDefaultAgentSettingsUpdate } from '../../../../../shared/agent-launch/choices/default-agent-settings'
import type { GlobalSettings } from '../../../../../shared/settings/global-settings-types'
import type { TuiAgent } from '../../../../../shared/agent-launch/catalog/tui-agent'
import type { NewWorkspaceComposerCardProps } from './new-workspace-composer-card-props'

type Observation = Pick<
  ReturnType<typeof useAgentMenuObservation>,
  'model' | 'preferences' | 'preferencesInherited'
>

/** The rows' host default and list govern picks; until a paired server states them, this computer's apply. Set as default saves to the same place. */
export function useComposerAgentPreferences(
  observation: Observation,
  settings: Pick<GlobalSettings, 'defaultTuiAgent' | 'disabledTuiAgents'> | null
): Pick<
  NewWorkspaceComposerCardProps,
  'defaultTuiAgent' | 'disabledTuiAgents' | 'onSetDefaultAgent'
> {
  const { model, preferencesInherited } = observation
  const preferences = preferencesInherited ? settings : observation.preferences
  const context = model.state === 'settled' ? model.pickerContext : undefined
  const host = preferencesInherited ? null : parseExecutionHostId(context?.executionHostId)
  const environmentId = host?.kind === 'runtime' ? host.environmentId : undefined
  const pairingRevision = context?.pairingRevision
  const runtimeId = context?.runtimeId ?? undefined
  const onSetDefaultAgent = useCallback(
    (next: TuiAgent | 'blank'): void => {
      if (!environmentId) {
        void saveAgentLaunchChoice(
          { type: 'default', agent: next },
          buildDefaultAgentSettingsUpdate(next)
        )
        return
      }
      mutateHostAgentLaunchSettings(
        { environmentId, pairingRevision, runtimeId },
        { type: 'default', agent: next }
      ).catch((error: unknown) => {
        toast.error(agentLaunchSettingsSaveError(error))
      })
    },
    [environmentId, pairingRevision, runtimeId]
  )
  return {
    defaultTuiAgent: preferences?.defaultTuiAgent,
    disabledTuiAgents: preferences?.disabledTuiAgents,
    onSetDefaultAgent
  }
}
