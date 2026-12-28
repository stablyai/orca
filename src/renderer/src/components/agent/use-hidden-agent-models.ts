import { useCallback, useMemo } from 'react'
import { useAppStore } from '@/store'
import { appStoreActions } from '@/store/actions'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { hiddenModelIdsForAgent, withAgentModelHidden } from '#shared/settings/hidden-agent-models'

const NO_HIDDEN_MODELS: ReadonlySet<string> = new Set()
let pendingHiddenModelUpdate: Promise<void> = Promise.resolve()

// Serialize whole-map writes so rapid eye clicks cannot overwrite each other's snapshot.
function enqueueHiddenModelToggle(agent: string, modelId: string, hidden: boolean): void {
  pendingHiddenModelUpdate = pendingHiddenModelUpdate
    .catch(() => {})
    .then(async () => {
      const byAgent = useAppStore.getState().settings?.hiddenModelIdsByAgent
      await appStoreActions.updateSettings({
        hiddenModelIdsByAgent: withAgentModelHidden(byAgent, agent, modelId, hidden)
      })
    })
}

function useHiddenAgentModelsState(): {
  hiddenIdsFor: (agent: string | undefined) => ReadonlySet<string>
  isHiddenFor: (agent: string | undefined, modelId: string) => boolean
  toggleHiddenFor: (agent: string | undefined, modelId: string) => void
} {
  const byAgent = useAppStoreKey('settings', (settings) => settings?.hiddenModelIdsByAgent)
  const hiddenIdsByAgent = useMemo(() => {
    const sets = new Map<string, ReadonlySet<string>>()
    for (const [agent, ids] of Object.entries(byAgent ?? {})) {
      sets.set(agent, new Set(ids))
    }
    return sets
  }, [byAgent])
  const hiddenIdsFor = useCallback(
    (agent: string | undefined): ReadonlySet<string> =>
      agent ? (hiddenIdsByAgent.get(agent) ?? NO_HIDDEN_MODELS) : NO_HIDDEN_MODELS,
    [hiddenIdsByAgent]
  )
  const isHiddenFor = useCallback(
    (agent: string | undefined, modelId: string) => hiddenIdsFor(agent).has(modelId),
    [hiddenIdsFor]
  )
  const toggleHiddenFor = useCallback(
    (agent: string | undefined, modelId: string) => {
      if (agent) {
        enqueueHiddenModelToggle(agent, modelId, !hiddenIdsFor(agent).has(modelId))
      }
    },
    [hiddenIdsFor]
  )
  return { hiddenIdsFor, isHiddenFor, toggleHiddenFor }
}

/** Hidden model ids for every agent, for cross-agent pickers that track per-agent visibility. */
export function useHiddenAgentModelsByAgent(): ReturnType<typeof useHiddenAgentModelsState> {
  return useHiddenAgentModelsState()
}

/** The person's hidden model ids for one agent, and a toggle that persists into global settings. */
export function useHiddenAgentModels(agent: string | undefined): {
  hiddenIds: ReadonlySet<string>
  toggleHidden: (modelId: string) => void
} {
  const byAgent = useAppStoreKey('settings', (settings) => settings?.hiddenModelIdsByAgent)
  const hiddenIds = useMemo(() => hiddenModelIdsForAgent(byAgent, agent), [byAgent, agent])
  const toggleHidden = useCallback(
    (modelId: string) => {
      if (agent) {
        enqueueHiddenModelToggle(agent, modelId, !hiddenIds.has(modelId))
      }
    },
    [agent, hiddenIds]
  )
  return { hiddenIds, toggleHidden }
}
