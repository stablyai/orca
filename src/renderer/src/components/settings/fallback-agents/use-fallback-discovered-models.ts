// The models a fallback row's host lists for its agent at run time, as Settings' default picker reads them.
import { useMemo } from 'react'
import { useAgentSettingsModelCatalog } from '@/components/agent/launch-settings/use-agent-settings-model-catalog'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import type { FallbackAgentId } from '../../../../../shared/settings/shared-fallback-agents'
import type { FallbackModelChoice } from './fallback-agent-list-edit'

const NONE: FallbackModelChoice[] = []

export function useFallbackDiscoveredModels(
  agent: FallbackAgentId,
  target: RuntimeClientTarget | null
): FallbackModelChoice[] {
  const { catalog } = useAgentSettingsModelCatalog(agent, target)
  return useMemo(
    () =>
      catalog && catalog.origin !== 'unknown'
        ? catalog.models
            // A model only a running chat reports may be gone from the account.
            .filter((model) => !model.runningOnly)
            .map((model) => ({ id: model.id, label: model.label }))
        : NONE,
    [catalog]
  )
}
