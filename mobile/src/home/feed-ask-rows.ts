import { markdownPreviewLine } from '../components/markdown/parsing/markdown-preview-line'
import { workspaceContextDetail } from '../agents/simple-session-lines'
import { accessRequestPerson } from '#shared/bots/access/bot-access-request'
import type { ActivityBotRow } from '../activity/activity-entries'
import type { Translate } from '../i18n/mobile-i18n'
import type { HomeBotRow } from './bots/home-bot-row-views'
import type { FeedAsk } from './use-feed-asks'

/** A Needs you line: a plain agent chat's ask, or a bot's newest ask with how many more it has. */
export type FeedAskRow =
  | { kind: 'agent'; key: string; at: number; ask: Extract<FeedAsk, { kind: 'agent' }> }
  | { kind: 'bot'; key: string; at: number; bot: ActivityBotRow; first: FeedAsk; more: number }

/** One line per bot, whatever its asks are (its chat, its items, people asking to use it), so one busy
 *  bot can't fill the list; agent chats that aren't a bot's keep a line each. Asks come newest first. */
export function feedAskRows(
  asks: readonly FeedAsk[],
  bots: readonly HomeBotRow[],
  unfetchedItemsByBot?: ReadonlyMap<string, number>
): FeedAskRow[] {
  const botById = new Map(
    bots.flatMap((bot): [string, ActivityBotRow][] =>
      bot.kind === 'bot' ? [[bot.bot.id, bot]] : []
    )
  )
  const rows: FeedAskRow[] = []
  const byBot = new Map<string, Extract<FeedAskRow, { kind: 'bot' }>>()
  for (const ask of asks) {
    const bot =
      ask.kind === 'agent'
        ? ask.row.entry.bot
          ? botById.get(ask.row.entry.bot.id)
          : undefined
        : ask.bot
    if (!bot) {
      if (ask.kind === 'agent') {
        rows.push({ kind: 'agent', key: ask.key, at: ask.at, ask })
      }
      continue
    }
    const group = byBot.get(bot.bot.id)
    if (group) {
      group.more += 1
      continue
    }
    const row = {
      kind: 'bot' as const,
      key: `bot:${bot.key}`,
      at: ask.at,
      bot,
      first: ask,
      more: unfetchedItemsByBot?.get(bot.key) ?? 0
    }
    byBot.set(bot.bot.id, row)
    rows.push(row)
  }
  return rows
}

/** Who asks on a Feed Needs you row: the bot's name, or the chat's title (workspace if untitled). */
export function feedAskTitle(line: FeedAskRow): string {
  if (line.kind === 'bot') {
    return line.bot.title
  }
  const raw = line.ask.row.title.trim()
  return (raw ? markdownPreviewLine(raw) || raw : '') || line.ask.row.entry.workspaceName
}

export function feedAskHost(line: FeedAskRow): string {
  return line.kind === 'agent' ? line.ask.row.hostId : line.bot.pairedHostId
}

/** The line's title, and deduplicated project/workspace context for agent chats. */
export function feedAskNames(line: FeedAskRow): { title: string; detail: string | null } {
  const title = feedAskTitle(line)
  if (line.kind !== 'agent') {
    return { title, detail: null }
  }
  const { entry } = line.ask.row
  return {
    title,
    detail: workspaceContextDetail(title, entry.repo, entry.workspaceName)
  }
}

/** The asks behind the bots' lines: the Bots tab's badge and its Needs you count. */
export function botAskCount(rows: readonly FeedAskRow[]): number {
  return rows.reduce((sum, row) => sum + (row.kind === 'bot' ? 1 + row.more : 0), 0)
}

/** What a waiting thing says, in one line: an item's question, a person's request, a chat's ask. */
export function feedAskText(ask: FeedAsk, t: Translate): string {
  return ask.kind === 'agent'
    ? ask.ask
    : ask.kind === 'item'
      ? markdownPreviewLine(ask.question)
      : t('activity.access.title', '{{person}} wants to ask {{bot}}', {
          person: accessRequestPerson(ask.request),
          bot: ask.bot.title
        })
}
