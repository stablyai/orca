import React from 'react'
import { formatAgentTypeLabel } from '../../../../../../shared/agent-status/presentation/agent-type-label'
import { lastEnteredDoneAt } from '@/components/dashboard/rows/agent-finished-timestamp'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { AgentMarkIcon } from '../activity/AgentMarkIcon'
import type { WorktreeCardController } from '../controller/use-worktree-card-controller'
import type { SlotAgentLine } from '../slots/worktree-card-slot-agent-signals'
import type { TitleStatus } from './worktree-card-title-status'

function urgency({ kind, monitoring }: SlotAgentLine['signal']): number {
  if (kind === 'working') {
    return monitoring ? 1 : 2
  }
  return kind === 'needs' ? 4 : kind === 'failed' ? 3 : 0
}

/** A quiet agent counts from its last finished turn, so one that only started never replaces it. */
function lineSince({ agent, signal }: SlotAgentLine): number {
  return (urgency(signal) > 0 ? signal.at : lastEnteredDoneAt(agent)) ?? 0
}

/** Not a subagent, whose type names its role, nor an agent that is not identified yet. */
export function hasLineLogo(agent: SlotAgentLine['agent']): boolean {
  return agent.rowSource !== 'subagent' && agent.agentType !== 'unknown'
}

/** The agent behind the row's state: the one that needs you, failed or works, else the last to finish. */
export function lineAgent(lines: readonly SlotAgentLine[]): SlotAgentLine | null {
  let best: SlotAgentLine | null = null
  for (const line of lines) {
    if (!hasLineLogo(line.agent)) {
      continue
    }
    const lead = best ? urgency(line.signal) - urgency(best.signal) : 1
    if (lead > 0 || (lead === 0 && best && lineSince(line) > lineSince(best))) {
      best = line
    }
  }
  return best
}

/** Which agent a one-line card runs. With none known the space stays while a sibling's logo needs it. */
export function WorktreeCardLineAgent({
  card,
  status
}: {
  card: WorktreeCardController
  status: TitleStatus
}): React.JSX.Element | null {
  const shown = useAppStoreKey('botSidebarView', (view) => view.workerDisplay.agentIcon)
  if (!shown) {
    return null
  }
  const line = lineAgent(status.slotAgentSignals.lines)
  const agentType = line?.agent.agentType ?? card.worktree.createdWithAgent
  const label = agentType && formatAgentTypeLabel(agentType)
  return (
    <span
      {...(label ? { role: 'img', 'aria-label': label, title: label } : { 'aria-hidden': true })}
      data-worktree-card-line-agent=""
      className="inline-flex size-3.5 shrink-0 items-center justify-center empty:in-data-line-group-agentless:hidden"
    >
      {agentType ? (
        <AgentMarkIcon agentType={agentType} active={line !== null && urgency(line.signal) > 0} />
      ) : null}
    </span>
  )
}
