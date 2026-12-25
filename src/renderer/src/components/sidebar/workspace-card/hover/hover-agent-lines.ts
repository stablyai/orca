import type { AgentDotState } from '@/components/agent/status/AgentStateDot'
import type { DashboardAgentRow } from '@/lib/agent-status/presentation/dashboard-agent-row'
import { sayNativeChatApprovalTranslated } from '@/components/native-chat/prompts/native-chat-interactive-prompt'
import type { Translate } from '@/i18n/use-translate'
import { resolveRowProgramStatus } from '@/lib/program-status/agent-row-presentation'
import { agentRowDisplayDotState } from '../../../../../../shared/agent-row-dot-state'
import { getAgentRowPrimaryText } from '../../../../../../shared/agent-status/presentation/agent-row-primary-text'
import type { AgentSessionStatusSummary } from '../../../../../../shared/agent-session/agent-session-wire'
import type { ProgramStatusPresentation } from '../../../../../../shared/program-status/presentation'
import { parseNativeChatApprovalEnvelope } from '../../../../../../shared/native-chat/input/approvals/native-chat-approval-envelope'
import { approvalJournalTitle } from '../../../../../../shared/native-chat/input/approvals/native-chat-approval-journal-copy'
import { parseInteractivePrompt } from '../../../../../../shared/native-chat/input/native-chat-interactive-prompt'
import { isCommandToolName } from '../../../../../../shared/native-chat/tools/native-chat-tool-activity'
import {
  getCompactAgentStatus,
  getCompactAgentTimestamp
} from '../activity/worktree-card-compact-agent-row'

export type HoverAgentLine = {
  row: DashboardAgentRow
  state: AgentDotState
  progress: number | undefined
  kind: 'needs-you' | 'failed' | 'working'
  /** The question, the reason or the step; null when the agent has said nothing of its own. */
  text: string | null
  at: number | null
}

// A finished or idle agent has no line: the row it belongs to already says so.
const LINE_KINDS: Partial<Record<AgentDotState, HoverAgentLine['kind']>> = {
  waiting: 'needs-you',
  blocked: 'needs-you',
  permission: 'needs-you',
  failed: 'failed',
  working: 'working',
  monitoring: 'working'
}

export function isSameName(a: string | null | undefined, b: string | null | undefined): boolean {
  return (a?.trim() ?? '') === (b?.trim() ?? '')
}

/** "Bash: pnpm test" is the command alone; "Edit: table.tsx" keeps its tool, or it says nothing. */
function currentStep(
  row: DashboardAgentRow,
  presentation: ProgramStatusPresentation,
  now: number,
  t: Translate,
  lastMessage?: string
): string | null {
  const status = getCompactAgentStatus(row, now, lastMessage, presentation, t)
  const tool = row.entry.toolName?.trim()
  return tool && isCommandToolName(tool) && status?.startsWith(`${tool}: `)
    ? status.slice(tool.length + 2)
    : status
}

/** What a terminal agent asks: its question, or its request with the command or file. */
function terminalRequest({ entry, agentType }: DashboardAgentRow): string | null {
  const { interactivePrompt, toolName, toolInput } = entry
  const say = sayNativeChatApprovalTranslated
  const card = parseInteractivePrompt(interactivePrompt, toolName, agentType, say)
  if (card?.kind === 'question') {
    return card.prompt.questions.find(({ question }) => question.trim())?.question.trim() ?? null
  }
  if (!card) {
    return null
  }
  // Why: the envelope's own summary can be raw JSON; the row names the command or file.
  const asked = parseNativeChatApprovalEnvelope(interactivePrompt)?.tool === toolName && toolInput
  const detail = (asked || card.approval.detail)?.trim()
  return detail ? `${card.approval.title} ${detail}` : card.approval.title
}

/** What a chat waits on, from its host's status: the chat's own row carries none of it. */
export function chatRequest(summary: AgentSessionStatusSummary | undefined): string | null {
  const question =
    summary?.awaitsBlockingQuestion?.text ??
    (summary?.awaitsAnswer ? summary.awaitsQuestion?.text : undefined)
  if (question?.trim()) {
    return question.trim()
  }
  const approval = summary?.awaitsApproval
  if (!approval) {
    return null
  }
  const { tool, input } = approval
  const say = sayNativeChatApprovalTranslated
  // Why: `tool` is a tool's name for some providers and the prompt's whole title for others.
  const title =
    tool === 'ExitPlanMode' || tool === 'Review proposed plan'
      ? say('planReviewTitle')
      : tool.endsWith('?')
        ? approvalJournalTitle({ title: tool }, say)
        : say('title', { value0: tool })
  return input ? `${title} ${input}` : title
}

function lineText(
  row: DashboardAgentRow,
  kind: HoverAgentLine['kind'],
  presentation: ProgramStatusPresentation,
  cardTitle: string,
  now: number,
  t: Translate
): string | null {
  const { entry } = row
  if (kind === 'failed') {
    // Why: only the provider's reason; the last message may be about something else.
    return entry.mainAgent?.failure?.message?.trim() || null
  }
  if (kind === 'needs-you') {
    // Why: an older message or task here would read as the question.
    return terminalRequest(row) || currentStep(row, presentation, now, t, '')
  }
  const task = getAgentRowPrimaryText(entry)
  return (
    currentStep(row, presentation, now, t) || (isSameName(task, cardTitle) ? null : task) || null
  )
}

/** The card's agent lines: those that work, failed or need you, the last ones first. */
export function getHoverAgentLines(
  rows: readonly DashboardAgentRow[],
  cardTitle: string,
  now: number,
  t: Translate
): HoverAgentLine[] {
  return rows
    .flatMap((row): HoverAgentLine[] => {
      const { presentation, dotStateOverride } = resolveRowProgramStatus(row)
      const state = dotStateOverride ?? agentRowDisplayDotState(row)
      const kind = LINE_KINDS[state]
      if (!kind || row.rowSource === 'subagent') {
        return []
      }
      const text = lineText(row, kind, presentation, cardTitle, now, t)
      const at = getCompactAgentTimestamp(row)
      return [{ row, state, progress: presentation.progress, kind, text, at }]
    })
    .toSorted(
      (a, b) =>
        Number(b.kind === 'needs-you') - Number(a.kind === 'needs-you') || (b.at ?? 0) - (a.at ?? 0)
    )
}
