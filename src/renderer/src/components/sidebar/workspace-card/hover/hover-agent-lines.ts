import type { AgentDotState } from '@/components/agent/status/AgentStateDot'
import type { DashboardAgentRow } from '@/components/dashboard/rows/dashboard-agent-row'
import { sayNativeChatApprovalTranslated } from '@/components/native-chat/prompts/native-chat-interactive-prompt'
import type { Translate } from '@/i18n/use-translate'
import { resolveRowProgramStatus } from '@/lib/program-status/agent-row-presentation'
import { agentRowDisplayDotState } from '../../../../../../shared/agent-row-dot-state'
import { getAgentRowPrimaryText } from '../../../../../../shared/agent-status/presentation/agent-row-primary-text'
import { interactivePromptLabel } from '../../../../../../shared/native-chat/input/native-chat-interactive-prompt'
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
function currentStep(row: DashboardAgentRow, now: number, t: Translate | undefined): string | null {
  const status = getCompactAgentStatus(row, now, undefined, undefined, t)
  const tool = row.entry.toolName?.trim()
  return tool && isCommandToolName(tool) && status?.startsWith(`${tool}: `)
    ? status.slice(tool.length + 2)
    : status
}

function lineText(
  row: DashboardAgentRow,
  kind: HoverAgentLine['kind'],
  cardTitle: string,
  now: number,
  t: Translate | undefined
): string | null {
  const { entry } = row
  if (kind === 'failed') {
    // Why: only the provider's reason; the last message may be about something else.
    return entry.mainAgent?.failure?.message?.trim() || null
  }
  const question =
    kind === 'needs-you' &&
    interactivePromptLabel(
      entry.interactivePrompt,
      entry.toolName,
      row.agentType,
      sayNativeChatApprovalTranslated
    )
  const task = getAgentRowPrimaryText(entry)
  return question || currentStep(row, now, t) || (isSameName(task, cardTitle) ? null : task) || null
}

/** The card's agent lines: those that work, failed or need you, the last ones first. */
export function getHoverAgentLines(
  rows: readonly DashboardAgentRow[],
  cardTitle: string,
  now: number,
  t?: Translate
): HoverAgentLine[] {
  return rows
    .flatMap((row): HoverAgentLine[] => {
      const { presentation, dotStateOverride } = resolveRowProgramStatus(row)
      const state = dotStateOverride ?? agentRowDisplayDotState(row)
      const kind = LINE_KINDS[state]
      if (!kind || row.rowSource === 'subagent') {
        return []
      }
      const text = lineText(row, kind, cardTitle, now, t)
      const at = getCompactAgentTimestamp(row)
      return [{ row, state, progress: presentation.progress, kind, text, at }]
    })
    .toSorted(
      (a, b) =>
        Number(b.kind === 'needs-you') - Number(a.kind === 'needs-you') || (b.at ?? 0) - (a.at ?? 0)
    )
}
