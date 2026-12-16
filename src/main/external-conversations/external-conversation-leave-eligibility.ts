// Who may make a bot leave its Slack thread, as Orca marks each delivery: a person who can ask the
// bot, writing in that very thread.
import {
  isSlackChannelThread,
  slackPlaceOfRef,
  slackThreadKeyOf,
  type SlackConversationLike
} from '../../shared/connectors/slack-mirror-state'

/** The Slack channel thread a message ref (`slack:T:C:thread:ts`) is in, as `T:C:thread`; null for
 *  DMs or any other ref. */
export function slackThreadOfRef(messageRef: string | undefined): string | null {
  const place = slackPlaceOfRef(messageRef)
  return place?.threadTs && !place.channelId.startsWith('D')
    ? `${place.teamId}:${place.channelId}:${place.threadTs}`
    : null
}

type Asker = Parameters<typeof askedInThread>[0]

/** Whether a person who can ask the bot wrote it, in the Slack channel thread `conversation` names:
 *  never another app, nor an Orca bot writing for someone. */
export function askedInThread(
  asker: {
    role: string
    app?: true
    via?: unknown
    messageRef?: string
  },
  conversation: SlackConversationLike
): boolean {
  const threadKey = isSlackChannelThread(conversation) ? slackThreadKeyOf(conversation) : null
  return (
    threadKey !== null &&
    (asker.role === 'owner' || asker.role === 'member') &&
    !asker.app &&
    !asker.via &&
    slackThreadOfRef(asker.messageRef) === threadKey
  )
}

/** A delivery's mark that its turn may leave the bot's Slack thread: only when a person who can ask
 *  the bot there wrote every message of its batch, as Orca found when it delivered it. */
export function leaveEligibleBatch(
  link: SlackConversationLike & { bot?: unknown },
  head: Asker | undefined,
  later: readonly { asker?: Asker }[] = []
): { leaveEligible?: true } {
  const askers = [head, ...later.map((each) => each.asker)]
  return link.bot &&
    link.source === 'slack' &&
    askers.every((asker) => asker !== undefined && askedInThread(asker, link))
    ? { leaveEligible: true }
    : {}
}
