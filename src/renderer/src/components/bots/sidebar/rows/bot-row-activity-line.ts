// A bot row's second line on the desktop: the shared pick (`selectBotRowLine`) read from the window's
// agent rows, as a workspace's agent row says them.
import type { DashboardAgentRow } from '@/lib/agent-status/presentation/dashboard-agent-row'
import type { Translate } from '@/i18n/use-translate'
import { agentRowTimeAt } from '@/components/dashboard/rows/agent-finished-timestamp'
import { getCompactAgentStatus } from '@/components/sidebar/workspace-card/activity/worktree-card-compact-agent-row'
import {
  selectBotRowLine as selectSharedBotRowLine,
  type BotRowLine,
  type BotRowLineInput as SharedBotRowLineInput,
  type BotRowLineReader
} from '#shared/bots/sidebar/bot-row-line'
import type { AgentSessionTurnRetryKind } from '#shared/agent-session/agent-session-turn-activity-wire'
import type { BotGroup } from '#shared/bots/groups/bot-group'
import { botGroupRowLine } from '#shared/bots/sidebar/bot-sidebar-entries'
import { botRowMessagePreview } from '#shared/bots/chats/bot-chat-preview-text'

export type { BotRowLine, BotRowPlace } from '#shared/bots/sidebar/bot-row-line'
export type BotRowLineInput = SharedBotRowLineInput<DashboardAgentRow>

/** The chat's words without its attempt count, which would change the row at every attempt. */
function retryingLabel(kind: AgentSessionTurnRetryKind, t: Translate): string {
  switch (kind) {
    case 'rate_limited':
      return t('components.native-chat.status.rateLimitedRetrying', 'Rate limited · retrying')
    case 'server_error':
      return t('components.native-chat.status.serverBusyRetrying', 'Server busy · retrying')
    case 'connection_error':
      return t(
        'components.native-chat.status.connectionProblemRetrying',
        'Connection problem · retrying'
      )
    case 'temporary_error':
      return t('components.native-chat.status.temporaryErrorRetrying', 'Temporary error · retrying')
  }
}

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
        t,
        (kind) => retryingLabel(kind, t)
      ),
    message: (row) => row.entry.lastAssistantMessage,
    at: agentRowTimeAt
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
