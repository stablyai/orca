// An agent's question from `orca question add`: a row that opens the asking agent's pane.
import React from 'react'
import { CircleHelp } from 'lucide-react'
import { AgentTypeIcon } from '@/components/agent/icons/agent-type-icon'
import { activateWorktreeAgentPane } from '@/lib/agent-session/open/use-worktree-agent-activation'
import { useAppStore } from '@/store'
import type { AppState } from '@/store/types'
import { ownWorkspaceEntries } from '@/lib/workspace/ownership/own-workspace-entries'
import { formatAgentTypeLabel } from '#shared/agent-status/presentation/agent-type-label'
import { markdownPlainText } from '#shared/markdown/markdown-plain-text'
import { makePaneKey, parsePaneKey } from '#shared/workspace-layout/stable-pane-id'
import { layoutContainsLeafId } from '#shared/workspace-layout/terminal-topology/terminal-pane-tree'
import type { AgentQuestion } from '#shared/orca-profiles/persisted-ui-state-types'
import type { BotItemAsk } from '#shared/bots/items/bot-item-ask'
import type { ActivityInboxEntry } from './activity-inbox-entries'
import { ActivityInboxRow } from './ActivityInboxRow'
import { useActivityInboxRowControls } from './ActivityInboxRowControls'

type QuestionEntry = Extract<ActivityInboxEntry, { kind: 'question' }>
type BotItemAskQuestion = BotItemAsk['questions'][number]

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
  const decision = ask.questions[0]
  const controls = useActivityInboxRowControls(entry)
  return (
    <ActivityInboxRow
      rowKey={entry.key}
      isFirst={isFirst}
      {...controls}
      avatar={<AgentTypeIcon agentType={question.agentType} size={14} />}
      title={decision.prompt}
      detail={choicesLine(decision)}
      detailTitle={choicesHint(decision)}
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

const choiceLabel = (decision: BotItemAskQuestion, index: number): string =>
  `${index + 1}. ${decision.options[index].label}${decision.recommended === index ? ' ★' : ''}`

function choicesLine(decision: BotItemAskQuestion): string | null {
  const labels = decision.options.map((_, index) => choiceLabel(decision, index))
  return labels.length > 0 ? labels.join(' · ') : null
}

function choicesHint(decision: BotItemAskQuestion): string | undefined {
  const lines = decision.options.map((option, index) =>
    [choiceLabel(decision, index), option.detail].filter(Boolean).join(': ')
  )
  return lines.length > 0 ? lines.join('\n') : undefined
}

type AskingPane = { worktreeId: string; tabId: string; paneKey: string }

/** Where the asking pane is now; 'gone' when its tab's layout is loaded without it; null when
 *  this window has not loaded it. Its leaf id survives moves, and this window can hear of a move
 *  before the host's rekeyed question reaches it. */
export function locateAskingPane(
  state: Pick<AppState, 'tabsByWorktree' | 'terminalLayoutsByTabId'>,
  paneKey: string
): AskingPane | 'gone' | null {
  const parsed = parsePaneKey(paneKey)
  if (!parsed) {
    return 'gone'
  }
  let byTabId: AskingPane | 'gone' | null = null
  for (const [worktreeId, tabs] of ownWorkspaceEntries(state.tabsByWorktree)) {
    for (const tab of tabs) {
      const layout = state.terminalLayoutsByTabId[tab.id]
      if (layoutContainsLeafId(layout?.root ?? null, parsed.leafId)) {
        return { worktreeId, tabId: tab.id, paneKey: makePaneKey(tab.id, parsed.leafId) }
      }
      if (tab.id === parsed.tabId) {
        byTabId = layout ? 'gone' : { worktreeId, tabId: tab.id, paneKey }
      }
    }
  }
  return byTabId
}

// The sidebar's agent-row path works before the pane has an Activity thread or its tab hydrates.
// A pane known gone opens nothing: that path would drop a live agent row it cannot find.
function revealAskingPane(question: AgentQuestion): void {
  const pane = locateAskingPane(useAppStore.getState(), question.paneKey)
  if (pane === 'gone') {
    return
  }
  if (pane) {
    activateWorktreeAgentPane(pane.worktreeId, pane.tabId, pane.paneKey)
    return
  }
  const tabId = parsePaneKey(question.paneKey)?.tabId
  if (question.worktreeId && tabId) {
    activateWorktreeAgentPane(question.worktreeId, tabId, question.paneKey)
  }
}
