// Who may make a bot leave its Slack thread, as Orca marks each delivery: a person who can ask the
// bot, writing in that very thread.

/** The Slack thread a message ref (`slack:T:C:thread:ts`) is in, as its conversation id starts
 *  (`T:C:thread`); null for any other ref. */
export function slackThreadOfRef(messageRef: string | undefined): string | null {
  const [scheme, team, channel, thread] = (messageRef ?? '').split(':').map(decodeURIComponent)
  return scheme === 'slack' && team && channel && thread ? `${team}:${channel}:${thread}` : null
}

/** The Slack channel thread (`T:C:ts`) a link answers: the one recorded for it (an automation run's
 *  `trigger:` conversation), else the one its id names (`T:C:ts:UBOT`); null for a DM or no thread. */
export function slackThreadOfLink(link: {
  source: string
  externalId: string
  slackThread?: string
}): string | null {
  if (link.source !== 'slack') {
    return null
  }
  // A bot's own conversation names its bot user last.
  const named = link.externalId.split(':')[3] ? link.externalId : ''
  const [team, channel, thread = ''] = (link.slackThread ?? named).split(':')
  return team && channel && !channel.startsWith('D') && /^\d+(?:\.\d+)?$/.test(thread)
    ? `${team}:${channel}:${thread}`
    : null
}

type Asker = Parameters<typeof askedInThread>[0]

/** Whether a person who can ask the bot wrote it, in the Slack thread `thread` (`T:C:ts`): never
 *  another app, nor an Orca bot writing for someone. */
export function askedInThread(
  asker: {
    role: string
    app?: true
    via?: unknown
    messageRef?: string
  },
  thread: string
): boolean {
  return (
    (asker.role === 'owner' || asker.role === 'member') &&
    !asker.app &&
    !asker.via &&
    slackThreadOfRef(asker.messageRef) === thread
  )
}

/** A delivery's mark that its turn may leave the bot's Slack thread: only when a person who can ask
 *  the bot there wrote every message of its batch, as Orca found when it delivered it. */
export function leaveEligibleBatch(
  link: { bot?: unknown; source: string; externalId: string; slackThread?: string },
  head: Asker | undefined,
  later: readonly { asker?: Asker }[] = []
): { leaveEligible?: true } {
  const thread = slackThreadOfLink(link)
  const askers = [head, ...later.map((each) => each.asker)]
  return link.bot &&
    thread &&
    askers.every((asker) => asker !== undefined && askedInThread(asker, thread))
    ? { leaveEligible: true }
    : {}
}
