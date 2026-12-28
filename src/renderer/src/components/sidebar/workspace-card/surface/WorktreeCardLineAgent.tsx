import React from 'react'
import { formatAgentTypeLabel } from '../../../../../../shared/agent-status/presentation/agent-type-label'
import { lastEnteredDoneAt } from '@/components/dashboard/rows/agent-finished-timestamp'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { AgentMarkIcon } from '../activity/AgentMarkIcon'
import type { WorktreeCardController } from '../controller/use-worktree-card-controller'
import type { SlotAgentLine } from '../slots/worktree-card-slot-agent-signals'
import type { TitleStatus } from './worktree-card-title-status'
import {
  useWorktreeLineProjectRepo,
  WORKTREE_LINE_ICON_WORKING_CUTOUT,
  WorktreeCardLineWorkingBadge,
  worktreeLineMark,
  worktreeLineWorkingPlacement
} from './WorktreeCardLineWorkingBadge'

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
  const display = useAppStoreKey('botSidebarView', (view) => view.workerDisplay)
  const hasProjectBadge = Boolean(
    useWorktreeLineProjectRepo(display.agentIcon && display.projectBadge, card.worktree)
  )
  if (!display.agentIcon) {
    return null
  }
  const line = lineAgent(status.slotAgentSignals.lines)
  const agentType = line?.agent.agentType ?? card.worktree.createdWithAgent
  const label = agentType && formatAgentTypeLabel(agentType)
  const showWorking =
    worktreeLineWorkingPlacement({
      mark: worktreeLineMark(status),
      statusShown: display.status,
      hasProjectBadge,
      hasAgentIcon: Boolean(agentType)
    }) === 'agent'
  return (
    <span
      data-worktree-card-line-agent={agentType ? 'logo' : ''}
      className="relative inline-flex size-3.5 shrink-0 items-center justify-center"
    >
      <span
        {...(label ? { role: 'img', 'aria-label': label, title: label } : { 'aria-hidden': true })}
        className="inline-flex size-full items-center justify-center"
        style={showWorking ? WORKTREE_LINE_ICON_WORKING_CUTOUT : undefined}
      >
        {agentType ? (
          <AgentMarkIcon agentType={agentType} active={line !== null && urgency(line.signal) > 0} />
        ) : null}
      </span>
      {showWorking ? <WorktreeCardLineWorkingBadge /> : null}
    </span>
  )
}
