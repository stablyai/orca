// A bot row's second line on the phone: the desktop's pick (`selectBotRowLine`), read from the bot
// home's agent rows as the phone's list reports them.
import type { RuntimeWorktreeAgentRow } from '#shared/worktree/catalog/runtime-worktree-contracts'
import { chatPaneKey } from '#shared/agent-session/view/chat-pane-address'
import {
  botRowLineText,
  botRowPreviewPaneKey,
  botWaitTimeFormat,
  selectBotRowLine,
  type BotRowLine,
  type BotRowLineReader
} from '#shared/bots/sidebar/bot-row-line'
import { compactAgentStatusLine } from '#shared/agent-status/presentation/agent-compact-status'
import { resolveProgramStatusPresentation } from '#shared/program-status/presentation'
import { botNeedsYouCount } from '#shared/bots/needs-you/bot-now'
import type { BotGroup } from '#shared/bots/groups/bot-group-schema'
import { botGroupRowLine } from '#shared/bots/sidebar/bot-sidebar-entries'
import { botRowLimit, type NamedUsageLimitStop } from '#shared/bots/core/bot-usage-limit-stop'
import type { BotRowStatus } from '#shared/bots/sidebar/bot-row-status'
import type { Translate } from '../i18n/mobile-i18n'
import { formatMobileNativeChatActiveTurnLabel } from '../session/native-chat/transcript/messages/native-chat-turn-status-copy'
import { agentDotState, agentRowTimeAt } from '../worktree/agent-lineage/agent-row-display'
import type { MobileBotRowFacts } from './host-bot-row-facts'
import { botOthersWorkScope, type BotOthersWork } from '#shared/bots/sharing/bot-others-work'
import { mobileUsageLimitStopText } from './core/mobile-usage-limit-copy'
import { botRowMessagePreview } from '#shared/bots/chats/bot-chat-preview-text'
import { PREVIEW_SOURCE_CHARS } from '../components/markdown/parsing/markdown-preview-line'

const phoneRows = (t: Translate): BotRowLineReader<RuntimeWorktreeAgentRow> => ({
  paneKey: (row) => row.paneKey,
  // Each host row is a pane of its own; provider subagents nest inside it.
  subagent: () => false,
  live: (row) => row.state === 'working' || row.state === 'blocked' || row.state === 'waiting',
  needsYou: (row) => row.state === 'blocked' || row.state === 'waiting',
  updatedAt: (row) => row.updatedAt,
  status: (row, now) => {
    // The host's wire sends null where the status entry leaves a field out.
    const entry = {
      ...row,
      agentType: row.agentType ?? undefined,
      toolName: row.toolName ?? undefined,
      toolInput: row.toolInput ?? undefined,
      lastAssistantMessage: row.lastAssistantMessage ?? undefined
    }
    return compactAgentStatusLine({
      entry,
      state: row.state,
      // The picker handles the message fallback separately so only it gets Markdown formatting.
      lastAssistantMessage: '',
      presentation: resolveProgramStatusPresentation(entry),
      now,
      labels: {
        stopping: t('worktree.agentRowDisplay.stopping', 'Stopping…'),
        monitoring: t('worktree.agentRowDisplay.monitoring', 'Monitoring background tasks'),
        retrying: (kind) =>
          formatMobileNativeChatActiveTurnLabel({ thinking: false, retry: { kind } }, t)
      }
    })
  },
  message: (row) => row.lastAssistantMessage,
  at: (row) => agentRowTimeAt(row)
})

/** The bot's one Needs you count as its row holds it (`botNeedsYouCount`): its own chats and runs
 *  still asking (a stale ask has decayed, as on the desktop) and its workers on a permission, beside its
 *  items and the people asking for access. The row's badge and line both say it; the open panel's Items
 *  tab also counts what only it reads. */
export function mobileBotRowNeedsYou(
  line: Pick<MobileBotRowFacts['line'], 'workers' | 'itemsNeedingYou'>,
  rows: readonly RuntimeWorktreeAgentRow[],
  now: number,
  othersWork?: BotOthersWork
): number {
  const asking = waitingRows(rows, othersWork, now).length
  return botNeedsYouCount(asking + (line.workers?.permission ?? 0), line.itemsNeedingYou ?? 0)
}

/** The bot's own chats and runs still asking its reader, newest first. */
export function waitingRows(
  rows: readonly RuntimeWorktreeAgentRow[],
  othersWork: BotOthersWork | undefined,
  now: number
): RuntimeWorktreeAgentRow[] {
  return readersRows(rows, othersWork)
    .filter((row) => {
      const dot = agentDotState(row, now)
      return dot === 'blocked' || dot === 'waiting'
    })
    .sort((a, b) => b.updatedAt - a.updatedAt)
}

/** The pane to open for one of a bot's chats; none for its Home Chat, where its home opens anyway. */
export function sideChatPaneKey(
  row: Pick<RuntimeWorktreeAgentRow, 'paneKey'>,
  chatSessionId: string | null | undefined
): string | undefined {
  return chatSessionId && row.paneKey === chatPaneKey(chatSessionId) ? undefined : row.paneKey
}

/** The Home's agent rows its reader's status counts: other people's chats and workers left out. */
export function readersRows<R extends Pick<RuntimeWorktreeAgentRow, 'paneKey'>>(
  rows: readonly R[],
  othersWork: BotOthersWork | undefined
): R[] {
  const scope = botOthersWorkScope(othersWork)
  return rows.filter((row) => !scope.hasPane(row.paneKey))
}

export function mobileBotRowLine(
  bot: Pick<MobileBotRowFacts, 'paused' | 'line' | 'othersWork'>,
  allRows: readonly RuntimeWorktreeAgentRow[],
  now: number,
  t: Translate
): BotRowLine | null {
  const rows = readersRows(allRows, bot.othersWork)
  return selectBotRowLine(
    {
      ...bot.line,
      paused: bot.paused,
      rows,
      needsYou: mobileBotRowNeedsYou(bot.line, rows, now),
      now
    },
    phoneRows(t)
  )
}

/** The line's words, as the desktop's row says them. */
export function mobileBotRowLineText(
  line: BotRowLine,
  now: number,
  t: Translate,
  intlLocale: string,
  preview = true
): string {
  const shown =
    preview && line.kind === 'activity' && line.isMessage
      ? { ...line, text: messagePreview(line.text) }
      : line
  return botRowLineText(shown, t, (by) =>
    new Intl.DateTimeFormat(intlLocale, botWaitTimeFormat(by, now)).format(by)
  )
}

/** The usage-limit line, said in place of a quiet line; null while the bot or a worker works or
 *  asks. Its own Home Chat goes unnamed: tapping the row opens it. */
function mobileBotRowLimitText(
  stop: NamedUsageLimitStop | null,
  line: BotRowLine | null,
  bot: {
    dot: BotRowStatus | null
    workers?: MobileBotRowFacts['line']['workers']
    chatSessionId: string | null | undefined
    chats?: MobileBotRowFacts['line']['chats']
  },
  now: number,
  t: Translate,
  intlLocale: string
): string | null {
  const { dot, workers } = bot
  const busy =
    dot === 'working' ||
    dot === 'permission' ||
    (workers?.working ?? 0) > 0 ||
    (workers?.permission ?? 0) > 0
  const limit = botRowLimit(stop, line, busy, bot, t)
  if (!limit) {
    return null
  }
  const place = limit.stop.sessionId === bot.chatSessionId ? null : limit.place
  return [place, mobileUsageLimitStopText(limit.stop, now, t, intlLocale)]
    .filter(Boolean)
    .join(' · ')
}

/** The usage-limit line (if any) and the non-Home chat pane a tap on the row should open, kept in
 *  sync so whatever chat the row previews is the one tapping opens. */
export function mobileBotRowLimitAndPane(
  stop: (NamedUsageLimitStop & { workspaceId: string }) | null,
  line: BotRowLine | null,
  bot: {
    dot: BotRowStatus | null
    workers?: MobileBotRowFacts['line']['workers']
    chatSessionId: string | null | undefined
    chats?: MobileBotRowFacts['line']['chats']
  },
  now: number,
  t: Translate,
  intlLocale: string,
  options?: { down?: boolean; asking?: boolean; homeWorktreeId?: string }
): { limitText: string | null; previewPaneKey: string | undefined } {
  const limitText = mobileBotRowLimitText(stop, line, bot, now, t, intlLocale)
  if (options?.down) {
    return { limitText, previewPaneKey: undefined }
  }
  if (limitText !== null) {
    const inHome =
      options?.homeWorktreeId === undefined || stop?.workspaceId === options.homeWorktreeId
    return {
      limitText,
      previewPaneKey:
        stop && inHome && stop.sessionId !== bot.chatSessionId
          ? chatPaneKey(stop.sessionId)
          : undefined
    }
  }
  return {
    limitText,
    previewPaneKey: options?.asking ? undefined : botRowPreviewPaneKey(line, bot.chatSessionId)
  }
}

function messagePreview(text: string): string {
  return botRowMessagePreview(text.slice(0, PREVIEW_SOURCE_CHARS))
}

/** A room's row line, the same on Home and a computer's page: its newest post, else how many are in it
 *  (its faces already show who). */
export function mobileBotGroupLine(
  group: Pick<BotGroup, 'latest'>,
  members: number,
  t: Translate,
  preview = true
): { text: string; at: number | null } {
  return group.latest
    ? botGroupRowLine(
        preview ? { latest: { ...group.latest, text: messagePreview(group.latest.text) } } : group,
        [],
        t('bots.groups.you', 'You')
      )
    : {
        text: t('bots.groups.memberAgents', '{{count}} agents', {
          count: members,
          defaultValue_one: '{{count}} agent'
        }),
        at: null
      }
}
