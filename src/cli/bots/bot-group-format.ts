import type { Bot } from '../../shared/bot-types'
import type { BotGroup } from '../../shared/bots/bot-group'
import { botGroupRoomTimeline } from '../../shared/bots/bot-group-room-order'
import { botGroupTurnReplyText } from '../../shared/bots/bot-group-schema'
import type { BotGroupTranscript } from '../../shared/bots/bot-group-transcript'

export function formatBotGroup(group: BotGroup): string {
  return `${group.name}  id: ${group.id}  revision: ${group.revision}`
}

export function formatBotGroupDetails(group: BotGroup, bots: readonly Bot[]): string {
  const names = new Map(bots.map(({ id, name }) => [id, name]))
  return [
    formatBotGroup(group),
    'Members',
    ...group.members.map(({ botId }) => `  ${names.get(botId) ?? botId}  id: ${botId}`),
    ...(group.remoteMembers ?? []).map(
      ({ name, computer, botId }) => `  ${name} (${computer})  id: ${botId}`
    ),
    'Threads',
    '  Main conversation',
    ...(group.threads ?? []).map(({ title, id }) => `  ${title ?? 'Thread'}  id: ${id}`)
  ].join('\n')
}

export type CliGroupTranscript = BotGroupTranscript & { nextBeforeSequence?: number }

export function formatBotGroupTranscript(transcript: CliGroupTranscript): string {
  const rows = botGroupRoomTimeline(transcript.messages, transcript.replies).map((message) => {
    const author = message.author.kind === 'owner' ? 'You' : message.author.name
    return [
      ...(message.detached ? [] : [`[${message.sequence}] ${author}`, message.text]),
      ...(message.images ?? []).map(({ name }) => `  [Image: ${name}]`),
      ...message.turns.map((turn) => {
        const reply = botGroupTurnReplyText(turn.reply, turn.answer)
        const status = turn.revoked ? 'Member removed' : (turn.error ?? turn.outcome)
        return `  ${turn.botName}: ${reply ?? status ?? (turn.reply === null ? 'No reply' : 'Pending')}`
      }),
      ...(message.remoteAsks ?? []).map(
        (ask) =>
          `  ${ask.name} (${ask.computer}): ${ask.reply?.kind === 'answer' ? ask.reply.text : (ask.error ?? (ask.stopped ? 'Stopped' : ask.state))}`
      )
    ]
      .filter(Boolean)
      .join('\n')
  })
  return [
    formatBotGroup(transcript.group),
    ...(rows.length ? rows : ['No messages.']),
    ...(transcript.nextBeforeSequence === undefined
      ? []
      : [`Earlier messages: pass --before ${transcript.nextBeforeSequence}`])
  ].join('\n\n')
}
