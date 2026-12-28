import type { AgentStatusSlice } from '../contracts/agent-status-slice-contract'
import type { AgentStatusRuntime } from '../status-ownership/agent-status-runtime'
import {
  programStatusFacetsEqual,
  type ProgramStatusFacet
} from '../../../../../../shared/program-status/facet'
import {
  pickPaneRowFacets,
  userAttentionsEqual,
  type UserAttention
} from '#shared/program-status/user-attention'
import { resolveAgentPaneAuthorityKey } from '../pane-authority/agent-pane-authority'

export function createAgentStatusProgramStatusActions(
  runtime: AgentStatusRuntime
): Pick<AgentStatusSlice, 'setAgentProgramStatus'> {
  const { set } = runtime
  return {
    setAgentProgramStatus: (
      paneKey: string,
      programStatus: ProgramStatusFacet | null,
      userAttention: UserAttention | null
    ) => {
      paneKey = resolveAgentPaneAuthorityKey(paneKey)
      let changed = false
      set((s, changedPaneKeys) => {
        const existing = s.agentStatusByPaneKey.get(paneKey)
        // Why no row creation: the facet rides an existing row and never decides one exists.
        if (
          !existing ||
          (programStatusFacetsEqual(existing.programStatus, programStatus ?? undefined) &&
            userAttentionsEqual(existing.userAttention, userAttention ?? undefined))
        ) {
          return s
        }
        changed = true
        changedPaneKeys.add(paneKey)
        const { programStatus: _facet, userAttention: _attention, ...rest } = existing
        const facets = pickPaneRowFacets({
          programStatus: programStatus ?? undefined,
          userAttention: userAttention ?? undefined
        })
        // Why the entry alone: timing, history, sort and attention must not read a facet tick as news.
        return {
          agentStatusByPaneKey: s.agentStatusByPaneKey.replace([[paneKey, { ...rest, ...facets }]])
        }
      })
      return changed
    }
  }
}
