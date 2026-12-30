// An agent's question from `orca question add`: a row that opens the asking agent's pane.
import React from 'react'
import { CircleHelp } from 'lucide-react'
import { AgentTypeIcon } from '@/components/agent/icons/agent-type-icon'
import { activateWorktreeAgentPane } from '@/lib/agent-session/open/use-worktree-agent-activation'
import { formatAgentTypeLabel } from '#shared/agent-status/presentation/agent-type-label'
import { markdownPlainText } from '#shared/markdown/markdown-plain-text'
import { parsePaneKey } from '#shared/workspace-layout/stable-pane-id'
import type { AgentQuestion } from '#shared/orca-profiles/persisted-ui-state-types'
import type { ActivityInboxEntry } from './activity-inbox-entries'
import { ActivityInboxRow } from './ActivityInboxRow'
import { useActivityInboxRowControls } from './ActivityInboxRowControls'

type QuestionEntry = Extract<ActivityInboxEntry, { kind: 'question' }>

export function QuestionEntryRow({
  entry,
  isFirst,
  selected,
  onOpened
}: {
  entry: QuestionEntry
  isFirst?: boolean
  selected: boolean
  onOpened: (entry: ActivityInboxEntry) => void
}): React.JSX.Element {
  const { question, where } = entry
  const { ask } = question
  const controls = useActivityInboxRowControls(entry)
  return (
    <ActivityInboxRow
      rowKey={entry.key}
      isFirst={isFirst}
      {...controls}
      avatar={<AgentTypeIcon agentType={question.agentType} size={14} />}
      title={ask.questions[0].prompt}
      timestamp={question.at}
      line={ask.context ? markdownPlainText(ask.context) : null}
      contextIcon={<CircleHelp className="size-3" aria-hidden />}
      context={[formatAgentTypeLabel(question.agentType), where].filter(Boolean).join(' · ')}
      selected={selected}
      onOpen={() => {
        onOpened(entry)
        revealAskingPane(question)
      }}
    />
  )
}

// The sidebar's agent-row path: works before the pane has an Activity thread, and a closed pane only drops its stale row.
function revealAskingPane(question: AgentQuestion): void {
  const tabId = parsePaneKey(question.paneKey)?.tabId
  if (question.worktreeId && tabId) {
    activateWorktreeAgentPane(question.worktreeId, tabId, question.paneKey)
  }
}
