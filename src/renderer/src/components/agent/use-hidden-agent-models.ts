import { useCallback, useMemo } from 'react'
import { appStoreActions } from '@/store/actions'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { hiddenModelIdsForAgent, withAgentModelHidden } from '#shared/settings/hidden-agent-models'

/** The person's hidden model ids for one agent, and a toggle that persists into global settings. */
export function useHiddenAgentModels(agent: string | undefined): {
  hiddenIds: ReadonlySet<string>
  toggleHidden: (modelId: string) => void
} {
  const byAgent = useAppStoreKey('settings', (settings) => settings?.hiddenModelIdsByAgent)
  const hiddenIds = useMemo(() => hiddenModelIdsForAgent(byAgent, agent), [byAgent, agent])
  const toggleHidden = useCallback(
    (modelId: string) => {
      if (!agent) {
        return
      }
      const hidden = !(byAgent?.[agent] ?? []).includes(modelId)
      void appStoreActions.updateSettings({
        hiddenModelIdsByAgent: withAgentModelHidden(byAgent, agent, modelId, hidden)
      })
    },
    [agent, byAgent]
  )
  return { hiddenIds, toggleHidden }
}
