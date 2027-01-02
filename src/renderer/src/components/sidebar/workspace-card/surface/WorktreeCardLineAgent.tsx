import React from 'react'
import { getWorktreeExecutionHostId } from '#shared/execution-host/execution-host'
import { lastEnteredDoneAt } from '@/components/dashboard/rows/agent-finished-timestamp'
import { getAgentLabel } from '@/lib/agent-catalog/agent-catalog'
import { recomputeOn } from '@/lib/recompute-on'
import { useHostAgentCatalogRevision } from '@/runtime/native-chat/agent-catalogs/use-host-structured-agent'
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

/** The agent behind the row's state: the one that needs you, failed or works, else the last to finish. */
export function lineAgent(lines: readonly SlotAgentLine[]): SlotAgentLine | null {
  let best: SlotAgentLine | null = null
  for (const line of lines) {
    // Neither has a logo: a subagent's type names its role, an unknown one is not identified yet.
    if (line.agent.rowSource === 'subagent' || line.agent.agentType === 'unknown') {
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
  const executionHostId = getWorktreeExecutionHostId(card.worktree, card.repo ?? undefined)
  const { revision, statuses } = useHostAgentCatalogRevision(executionHostId)
  if (!shown) {
    return null
  }
  const line = lineAgent(status.slotAgentSignals.lines)
  const agentType = line?.agent.agentType ?? card.worktree.createdWithAgent
  const label = recomputeOn(
    [revision, statuses],
    () => agentType && getAgentLabel(agentType, executionHostId, statuses)
  )
  return (
    <span
      {...(label ? { role: 'img', 'aria-label': label, title: label } : { 'aria-hidden': true })}
      data-worktree-card-line-agent={agentType ? 'logo' : ''}
      className="inline-flex size-3.5 shrink-0 items-center justify-center"
    >
      {agentType ? (
        <AgentMarkIcon
          agentType={agentType}
          executionHostId={executionHostId}
          active={line !== null && urgency(line.signal) > 0}
        />
      ) : null}
    </span>
  )
}
