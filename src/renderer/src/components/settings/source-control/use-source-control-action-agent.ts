import { useEffect } from 'react'
import type { TuiAgent } from '../../../../../shared/agent-launch/catalog/tui-agent'
import { isCustomAgentId } from '../../../../../shared/source-control/ai/generation/commit-message-agent-spec'
import { pickSourceControlLaunchAgent } from '../../../../../shared/source-control/ai/source-control-launch-agent-selection'
import type { SourceControlActionRecipe } from '../../../../../shared/source-control/ai/recipes/source-control-ai-actions'
import type { GlobalSettings } from '../../../../../shared/settings/global-settings-types'
import { readNativeDetectedAgents } from '@/store/slices/agent-inventory/local-detected-agent-store-state'
import { useAppStore } from '@/store/index'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { appStoreActions } from '@/store/actions'

type ActionAgent = { status: 'pending' } | { status: 'ready'; agent: TuiAgent | null }

export function useSourceControlActionAgentInventory(enabled = true): void {
  const ensure = appStoreActions.ensureNativeDetectedAgents
  useEffect(() => {
    if (enabled) {
      void ensure()
    }
  }, [enabled, ensure])
}

/** The agent an action launches; pending until detection says which agents can run. */
export function useSourceControlActionAgent(
  selected: SourceControlActionRecipe['agentId'],
  defaultAgent: GlobalSettings['defaultTuiAgent']
): ActionAgent & { resolve: (agent: SourceControlActionRecipe['agentId']) => ActionAgent } {
  const disabledAgents = useAppStoreKey('settings', (settings) => settings?.disabledTuiAgents)
  const detected = useAppStore(readNativeDetectedAgents)
  const resolve = (selected: SourceControlActionRecipe['agentId']): ActionAgent =>
    detected === null
      ? { status: 'pending' }
      : {
          status: 'ready',
          agent: pickSourceControlLaunchAgent({
            savedAgent: selected && !isCustomAgentId(selected) ? selected : null,
            defaultAgent,
            detectedAgents: detected,
            disabledAgents
          })
        }
  return { ...resolve(selected), resolve }
}
