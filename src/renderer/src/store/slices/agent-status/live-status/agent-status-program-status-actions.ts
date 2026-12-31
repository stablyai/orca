import { normalizeAgentWaitReason } from '#shared/agent-status/wait-reason/agent-wait-reason'
import type { AgentStatusSlice } from '../contracts/agent-status-slice-contract'
import type { AgentStatusRuntime } from '../status-ownership/agent-status-runtime'
import {
  programStatusFacetsEqual,
  type ProgramStatusFacet
} from '../../../../../../shared/program-status/facet'
import { resolveAgentPaneAuthorityKey } from '../pane-authority/agent-pane-authority'

export function createAgentStatusProgramStatusActions(
  runtime: AgentStatusRuntime
): Pick<AgentStatusSlice, 'setAgentProgramStatus' | 'setAgentWaitReason'> {
  const { set } = runtime
  return {
    setAgentProgramStatus: (paneKey: string, programStatus: ProgramStatusFacet | null) => {
      paneKey = resolveAgentPaneAuthorityKey(paneKey)
      let changed = false
      set((s, changedPaneKeys) => {
        const existing = s.agentStatusByPaneKey.get(paneKey)
        // Why no row creation: the facet rides an existing row and never decides one exists.
        if (
          !existing ||
          programStatusFacetsEqual(existing.programStatus, programStatus ?? undefined)
        ) {
          return s
        }
        changed = true
        changedPaneKeys.add(paneKey)
        const { programStatus: _previous, ...rest } = existing
        // Why the entry alone: timing, history, sort and attention must not read a facet tick as news.
        return {
          agentStatusByPaneKey: s.agentStatusByPaneKey.replace([
            [paneKey, programStatus ? { ...rest, programStatus } : rest]
          ])
        }
      })
      return changed
    },
    setAgentWaitReason: (paneKey: string, waitReason: string | null) => {
      paneKey = resolveAgentPaneAuthorityKey(paneKey)
      const normalized = waitReason === null ? undefined : normalizeAgentWaitReason(waitReason)
      let changed = false
      set((s, changedPaneKeys) => {
        const existing = s.agentStatusByPaneKey.get(paneKey)
        if (!existing || existing.waitReason === normalized) {
          return s
        }
        changed = true
        changedPaneKeys.add(paneKey)
        const { waitReason: _previous, ...rest } = existing
        // Why the entry alone: timing, history, sort and attention must not treat wait reasons as Needs You or news.
        return {
          agentStatusByPaneKey: s.agentStatusByPaneKey.replace([
            [paneKey, normalized ? { ...rest, waitReason: normalized } : rest]
          ])
        }
      })
      return changed
    }
  }
}
