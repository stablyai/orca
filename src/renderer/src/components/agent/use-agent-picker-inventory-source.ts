import { useEffect, useMemo } from 'react'
import { refreshOldModelCatalog } from '@/runtime/native-chat/model-catalogs/old-model-catalog-refresh'
import { relistsOldModelsOnPickerOpen } from '../../../../shared/agent-session/options/model-catalog/agent-model-catalog-ownership'
import { structuredAgentSessionTargetForHost } from '@/runtime/native-chat/session-ownership/structured-agent-session-owner'
import type { AgentPickerEntry } from '../../../../shared/agent-launch/picker/agent-launch-picker'
import {
  currentAgentPickerAcquisition,
  retryAgentPickerCatalog
} from './agent-launch-picker-acquisition'
import { createAgentPickerInventorySource } from './agent-picker-inventory-source'

/** The entries an opened picker shows. It keeps them while the host lists an old catalog again, then
 *  reads the new one. */
export function useAgentPickerInventorySource(
  key: string,
  open: boolean,
  viewActive: boolean,
  fallback: AgentPickerEntry[],
  executionHostId: string | undefined,
  worktree: string | undefined
) {
  // A new generation starts from the shared acquisition (or the fallback) until it publishes.
  const source = useMemo(
    () =>
      createAgentPickerInventorySource(
        (open ? currentAgentPickerAcquisition(key) : undefined) ?? fallback
      ),
    [key, open, fallback]
  )
  useEffect(() => {
    const target = structuredAgentSessionTargetForHost(executionHostId)
    if (!open || !viewActive || !target) {
      return
    }
    let closed = false
    const find = () =>
      source.getSnapshot().find((entry) => relistsOldModelsOnPickerOpen(entry.agent))
    const agent = find()?.agent
    if (agent) {
      void refreshOldModelCatalog(target, { agent, ...(worktree ? { worktree } : {}) }).then(
        (listedAt) => {
          const shown = find()?.catalog
          if (
            !closed &&
            listedAt !== undefined &&
            !(shown && shown.origin !== 'unknown' && shown.fetchedAt === listedAt)
          ) {
            retryAgentPickerCatalog(key, agent)
          }
        }
      )
    }
    return () => {
      closed = true
    }
  }, [executionHostId, key, open, source, viewActive, worktree])
  return source
}
