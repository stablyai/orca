import { botRequestAskerLabel, passiveHandoffEnd, type BotRequestRecord } from './bot-request-view'

/** Why a bot request ended without an answer: its turn ended or failed, or it was never read. */
export const BOT_REQUEST_DROP_REASONS = [
  'paused',
  'deleted',
  'new-chat',
  'chat-deleted',
  'withdrawn',
  'unpaired'
] as const
export type BotRequestNoticeWhy =
  | 'ended'
  | 'failed'
  | 'failed-continues'
  | (typeof BOT_REQUEST_DROP_REASONS)[number]

/** Why a request came back with no answer, for the sender to act on. */
export function botRequestUnansweredText(
  record: BotRequestRecord,
  why: BotRequestNoticeWhy,
  /** On a failure: why, as its chat words it; absent when the host recorded no reason. */
  failure?: string
): string {
  const bot = record.toBotName
  const failedTurn = `${bot}'s turn failed${failure ? `: ${failure}` : ' with an error.'}`
  // Orca continues the turn itself after the reset: redoing it now would do the work twice.
  if (why === 'failed-continues') {
    return `${failedTurn} Your ${record.purpose} hasn't been handled yet; ${bot} continues on its own when the limit resets, so don't redo it.`
  }
  // A handoff it read is its job now: no reply yet isn't a refusal.
  if (why === 'ended' && passiveHandoffEnd(record)) {
    return `${bot} read your handoff and ended its turn without a reply; the job is still ${bot}'s, so don't redo it or call it dropped. ${record.group ? `The room shows ${bot}'s turn.` : `Your owner's card reads that ${bot} has it.`}`
  }
  const what =
    why === 'ended'
      ? `${bot} ended its turn without answering your ${record.purpose}`
      : why === 'failed'
        ? `${failedTurn} It ended without answering your ${record.purpose}`
        : why === 'new-chat'
          ? `${bot} started a new Chat before it read your ${record.purpose}`
          : why === 'withdrawn'
            ? `${bot}'s owner removed your ${record.purpose} before ${bot} read it`
            : why === 'chat-deleted'
              ? `${bot}'s chat was deleted before it read your ${record.purpose}`
              : why === 'unpaired'
                ? `${bot}'s owner unpaired its computer from this one before ${bot} answered your ${record.purpose}`
                : `${bot} was ${why} before it read your ${record.purpose}`
  return record.fromWorker
    ? `${what}, so do it yourself or tell ${record.fromBotName} that ${bot} couldn't take it.`
    : `${what}, so do it yourself or tell ${(record.askedBy ?? record.askers).map(botRequestAskerLabel).join(', ')} that ${bot} couldn't take it.`
}
