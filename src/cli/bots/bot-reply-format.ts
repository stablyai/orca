// What `orca bot reply` prints for each thing it did.
import type { ConnectorReplyAnswer } from '#shared/rpc-contract/connectors/connector-rpc-results'
import { BOT_QUIET_MARKER } from '#shared/bot-quiet-result'
import type { ActionResult } from '../slack/slack-action-format'

// Each says what was true and what to do instead; a Home chat or automation run is the common case.
export const REPLY_REFUSALS: Readonly<Record<string, string>> = {
  not_a_cloud_conversation:
    "Nothing was posted: this chat isn't attached to a Slack, GitHub, Linear, Discord, Telegram, Feishu / Lark or iMessage conversation on this host. A reply works only in a conversation someone started by messaging the bot there, or an event's run that answers in its thread. Your Home chat has none, and an automation run has one only when its results go to the event's thread (--results-to thread); put it in your final message, which goes wherever this chat's results go.",
  bot_chat_reply:
    'Nothing was posted: this is your Chat, which has no one conversation to post into. Your final message is posted when you finish.',
  not_this_bots_conversation:
    "Nothing was posted: this chat's conversation doesn't belong to this bot.",
  reply_not_saved: 'Nothing was posted: the reply could not be saved.'
}

export type BotReplyCardResult = {
  status: 'posted' | 'queued'
  place: string
  url?: string
  unconfirmed?: true
  notices?: string[]
}

export type BotReplyResult = {
  reacted?: string
  reply?: ConnectorReplyAnswer
  attached?: ActionResult & { files: number; posts: number; place?: string; unconfirmed?: true }
  offered?: ActionResult & { choices: number; place?: string; unconfirmed?: true }
  card?: BotReplyCardResult
}

export function formatCard(card: BotReplyCardResult): string {
  const status =
    card.status === 'posted'
      ? `Posted the card to ${card.place}.`
      : `Sent the card; Orca Cloud will post it to ${card.place}.${card.unconfirmed ? " Orca couldn't confirm it posted; read the thread before sending it again." : ''}`
  return [status, ...(card.url ? [card.url] : []), ...(card.notices ?? [])].join('\n')
}

export function formatOffered(offered: NonNullable<BotReplyResult['offered']>): string {
  const place = offered.place ?? offered.target?.label ?? 'the thread'
  const buttons = offered.choices === 1 ? '1 button' : `${offered.choices} buttons`
  // Slack took the words without their buttons: the cloud's note says so, and no press will come.
  if (offered.note) {
    return [`Posted to ${place}.`, offered.note, ...(offered.notices ?? [])].join('\n')
  }
  return [
    offered.queued
      ? `Sent with ${buttons}; Orca Cloud will post it to ${place}.${offered.unconfirmed ? " Orca couldn't confirm it posted; read the thread before sending it again." : ''}`
      : `Posted to ${place} with ${buttons}.`,
    // The agent waits on this, so it should know what a press looks like when it comes.
    "A press comes back to you as that person's next message in this thread, with the button's label as its text.",
    ...(offered.notices ?? [])
  ].join('\n')
}

export function formatReply(reply: ConnectorReplyAnswer, withNotes: boolean): string {
  const place = reply.place ?? 'the thread'
  return [
    reply.status === 'posted'
      ? `Posted to ${place}.`
      : reply.local
        ? `Queued for ${place}.`
        : `Sent; Orca Cloud will post it to ${place}.`,
    // Not after line notes: on a pull request the final message isn't posted then.
    ...(withNotes
      ? []
      : [
          `Your final message posts there too: if this was only a note, put the answer in it; if you already gave the whole answer here, make it only ${BOT_QUIET_MARKER}.`
        ]),
    ...(reply.notices ?? [])
  ].join('\n')
}

export function formatAttached(attached: NonNullable<BotReplyResult['attached']>): string {
  const one = attached.files === 1
  const what = one
    ? 'The file'
    : attached.posts > 1
      ? `${attached.files} files, one message each,`
      : `${attached.files} files`
  const place = attached.place ?? attached.target?.label ?? 'the thread'
  const queued = `${what} went to Orca Cloud, which posts ${one ? 'it' : 'them'} to ${place} shortly.`
  const status = !attached.queued
    ? `${what} posted to ${place}.`
    : attached.unconfirmed
      ? `${queued} Orca couldn't confirm ${one ? 'it' : 'they'} posted; read the thread before sending ${one ? 'it' : 'them'} again.`
      : queued
  return [status, ...(attached.notices ?? [])].join('\n')
}
