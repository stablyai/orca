// A bot row's second line on the desktop: the shared pick (`selectBotRowLine`) read from the window's
// agent rows, as a workspace's agent row says them.
import { getAgentRowPrimaryText } from '#shared/agent-status/presentation/agent-row-primary-text'
import type { AgentStatusEntry } from '#shared/agent-status/contracts/agent-status-types'
import { resolveAgentRowState } from '#shared/agent-status/presentation/agent-row-decay-state'
import type { WorktreeStatus } from '#shared/worktree/row-display/worktree-status-rollup'
import { newestBotActivity } from '#shared/bots/sidebar/bot-row-activity'
import type { DashboardAgentRow } from '@/lib/agent-status/presentation/dashboard-agent-row'
import type { Translate } from '@/i18n/use-translate'
import {
  getCompactAgentStatus,
  getCompactAgentTimestamp
} from '@/components/sidebar/workspace-card/activity/worktree-card-compact-agent-row'
import {
  selectBotRowLine as selectSharedBotRowLine,
  type BotRowLine,
  type BotRowLineInput as SharedBotRowLineInput,
  type BotRowLineReader
} from '../../../../../../shared/bots/sidebar/bot-row-line'
import type { BotGroup } from '../../../../../../shared/bots/groups/bot-group'
import { botGroupRowLine } from '../../../../../../shared/bots/sidebar/bot-sidebar-entries'
import { botRowMessagePreview } from '#shared/bots/chats/bot-chat-preview-text'

export type { BotRowLine, BotRowPlace } from '../../../../../../shared/bots/sidebar/bot-row-line'
export type BotRowLineInput = SharedBotRowLineInput<DashboardAgentRow>

// Built per call on the render's t: React Compiler memoizes the pick on its inputs, so a status read
// through module translate() ("Stopping…", "Monitoring background tasks") kept the previous
// language after a switch until the rows or the minute tick changed.
function desktopRows(t: Translate): BotRowLineReader<DashboardAgentRow> {
  return {
    paneKey: (row) => row.paneKey,
    subagent: (row) => row.rowSource === 'subagent',
    // Working, or stopped on a question for the owner.
    live: (row) => row.state === 'working' || row.state === 'blocked' || row.state === 'waiting',
    needsYou: (row) => row.state === 'blocked' || row.state === 'waiting',
    updatedAt: (row) => row.entry.updatedAt,
    status: (row, now) =>
      getCompactAgentStatus(
        row,
        now,
        row.entry.lastAssistantMessageIsToolOutput ? undefined : '',
        undefined,
        t
      ),
    message: (row) => row.entry.lastAssistantMessage,
    at: (row) => getCompactAgentTimestamp(row)
  }
}

/** A waiting or failed pane can outrank a running one in the workspace summary. */
export function workerWorkTitles(
  entries: readonly AgentStatusEntry[],
  status: WorktreeStatus,
  name: string,
  now: number,
  workingTitleCount: number
): string[] {
  const running = entries.filter((entry) => resolveAgentRowState(entry, now, false) === 'working')
  if (running.length || workingTitleCount) {
    return [
      ...running.map((entry) => getAgentRowPrimaryText(entry) || name),
      ...Array.from({ length: workingTitleCount }, () => name)
    ]
  }
  return status === 'working' || status === 'monitoring' ? [name] : []
}

export function currentBotWorkLine(
  input: BotRowLineInput,
  workerTitles: readonly string[],
  workingTitleCount: number,
  preview: BotRowLine | null,
  t: Translate
): BotRowLine {
  const running = input.rows.filter(
    (row) => row.rowSource !== 'subagent' && row.state === 'working'
  )
  const active = newestBotActivity(running, (row) => row.entry.updatedAt)
  // The workspace title filter already excludes panes with a fresh agent row.
  const count = running.length + workingTitleCount + workerTitles.length
  if (!count) {
    if (preview?.kind === 'reading') {
      return preview
    }
    return { kind: 'activity', text: t('bots.options.workIdle', 'Idle'), at: null, place: null }
  }
  const task = active
    ? getAgentRowPrimaryText(active.entry) || desktopRows(t).status(active, input.now)
    : workerTitles[0]
  const title = task || t('bots.options.workRunning', 'Working')
  return {
    kind: 'activity',
    text:
      count === 1
        ? title
        : t('bots.options.workMore', '{{title}} · +{{more}} more', { title, more: count - 1 }),
    paneKey: active?.paneKey,
    at: null,
    place: null
  }
}

/** The shared pick, read from the window's agent rows, its status labels said with `t`. */
export function selectBotRowLine(input: BotRowLineInput, t: Translate): BotRowLine | null {
  const line = selectSharedBotRowLine(input, desktopRows(t))
  return line?.kind === 'activity' && line.isMessage
    ? { ...line, text: botRowMessagePreview(line.text) }
    : line
}

// Format the post before joining it to literal author or member names.
export function selectBotGroupRowLine(
  group: Pick<BotGroup, 'latest'>,
  members: readonly { name: string }[],
  ownerName: string
): { text: string; at: number | null } {
  const { latest } = group
  return botGroupRowLine(
    latest ? { latest: { ...latest, text: botRowMessagePreview(latest.text) } } : group,
    members,
    ownerName
  )
}
