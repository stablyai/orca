import type { AgentRowState } from '#shared/agent-status/presentation/agent-row-decay-state'
import type { AgentChildRowModel } from '#shared/agent-status/presentation/agent-child-row-model'
import type { DashboardAgentRow } from '@/lib/agent-status/presentation/dashboard-agent-row'
import {
  buildAgentRowLineageTree,
  type AgentRowLineageTree
} from '@/lib/agent-status/presentation/agent-row-lineage-model'
import { agentRowDisplayDotState } from '#shared/agent-row-dot-state'
import { resolveRowProgramStatus } from '@/lib/program-status/agent-row-presentation'
import { classifySlotLine, slotLineAt, type SlotLineSignal } from './worktree-card-slot-signal'

export type SlotAgentLine = {
  agent: DashboardAgentRow
  signal: SlotLineSignal
}

export type SlotAgentSignals = {
  rootRows: readonly DashboardAgentRow[]
  childrenByParentPaneKey: ReadonlyMap<string, readonly DashboardAgentRow[]>
  rootCount: number
  lines: SlotAgentLine[]
  allSignals: SlotLineSignal[]
}

/** One agent's dot and slot kind, program-status blocks included; visible lines and collapsed rollups both read this. */
function projectSlotAgentLine(
  agent: {
    state: AgentRowState
    entry: DashboardAgentRow['entry']
    childRow?: Pick<AgentChildRowModel, 'displayState'>
  },
  unreadCompletion: boolean,
  ownState?: 'working' | 'done'
) {
  const { presentation, dotStateOverride } = resolveRowProgramStatus(
    ownState ? { ...agent, entry: { ...agent.entry, state: ownState } } : agent
  )
  const dotState =
    dotStateOverride ?? agentRowDisplayDotState(ownState ? { ...agent, state: ownState } : agent)
  return {
    dotState,
    kind: classifySlotLine({
      dotState,
      needsAttention: Boolean(presentation.attention),
      unreadCompletion
    })
  }
}

/** `unread[i]` is the acknowledgement-based unread flag for `agents[i]` (`selectAgentRowsUnread`). */
export function buildSlotAgentSignals(
  agents: readonly DashboardAgentRow[],
  unread: readonly boolean[],
  lineageTree: AgentRowLineageTree<DashboardAgentRow> = buildAgentRowLineageTree(agents)
): SlotAgentSignals {
  const lines = agents.map((agent, index): SlotAgentLine => {
    const leadState = agent.entry.mainAgent?.state
    // The child already accounts for the wait folded into its parent's state.
    const ownState =
      agent.state === 'waiting' &&
      (leadState === 'working' || leadState === 'done') &&
      lineageTree.childrenByParentPaneKey
        .get(agent.paneKey)
        ?.some(
          (child) =>
            child.rowSource === 'subagent' &&
            child.activationPaneKey === agent.paneKey &&
            child.childRow?.displayState === 'waiting'
        )
        ? leadState
        : undefined
    const { dotState, kind } = projectSlotAgentLine(agent, unread[index] ?? false, ownState)
    return {
      agent,
      signal: { kind, at: slotLineAt(agent, kind), monitoring: dotState === 'monitoring' }
    }
  })
  return {
    rootRows: lineageTree.rootRows,
    childrenByParentPaneKey: lineageTree.childrenByParentPaneKey,
    rootCount: lineageTree.rootRows.length,
    lines,
    allSignals: lines.map((line) => line.signal)
  }
}
