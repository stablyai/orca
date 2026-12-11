import type { BotGroupMessage } from '../../shared/bots/bot-group'
import { blankBotGroupQuotedReply } from '../../shared/bots/bot-group-mentions'
import { blankBotGroupMarkdown } from './bot-group-mention-handoffs'
import type { BotGroupRuntime } from './bot-group-runtime'
import { isGroupTurnStopped } from './bot-group-stopped-turn'

type ReportMember = { id: string; name: string }

export async function addressedBotGroupReportRecipients(
  message: BotGroupMessage,
  roster: readonly ReportMember[]
): Promise<string[]> {
  if (message.author.kind !== 'bot') {
    return []
  }
  const author = message.author.id
  const text = blankBotGroupQuotedReply(await blankBotGroupMarkdown(message.text))
  return roster
    .filter(({ id, name }) => id !== author && name.length > 0 && explicitlyAsked(text, name))
    .map(({ id }) => id)
}

function explicitlyAsked(text: string, name: string): boolean {
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const address = `@?${escaped}(?![\\p{L}\\p{N}_])`
  const request = '(?:please\\b|(?:can|could|would|will) you\\b|请)'
  const imperative =
    '(?:check|confirm|fix|inspect|investigate|reproduce|rerun|review|test|verify)\\b'
  const addressedRequest = `(?:[,，:：]?\\s*${request}|[,，:：]\\s*(?:${imperative}|[^.!?\\n]*[?？]))`
  return new RegExp(
    `(?:^|[.!?;。！？；\\n])\\s*${address}\\s*${addressedRequest}|` +
      `(?:^|[.!?;。！？；\\n])\\s*(?:please|can|could|would|will)\\s+${address}(?:\\s|[,，:：])`,
    'iu'
  ).test(text)
}

export function uninvitedBotGroupReportRecipients(
  groups: BotGroupRuntime,
  report: BotGroupMessage,
  recipients: string[]
): string[] {
  if (!report.reportOperationId || report.author.kind !== 'bot') {
    return recipients
  }
  const source = groups.store.operationMessage(report.reportOperationId)
  const turn = source?.turns.find(({ operationId }) => operationId === report.reportOperationId)
  if (
    !source ||
    !turn ||
    source.groupId !== report.groupId ||
    source.threadId !== report.threadId ||
    isGroupTurnStopped(groups, source, turn)
  ) {
    return []
  }
  const invited = new Set([turn.botId, ...(turn.handedOff ?? []), ...(turn.mailed ?? [])])
  return recipients.filter((id) => !invited.has(id))
}
