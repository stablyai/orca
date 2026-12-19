import type { BotGroup, BotGroupMessage } from '../../shared/bots/bot-group'
import type { BotGroupTranscript } from '../../shared/bots/bot-group-transcript'

function oneLine(text: string, max = 160): string {
  const flat = text.replace(/\s+/g, ' ').trim()
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat
}

function replyModeText(group: BotGroup): string {
  const mode = group.replyMode
  if (mode.kind === 'bot') {
    const member = group.members.find((entry) => entry.botId === mode.botId)
    return member ? `bot:${mode.botId}` : `bot:${mode.botId}`
  }
  return mode.kind
}

function authorText(message: BotGroupMessage): string {
  return message.author.kind === 'owner' ? 'owner' : `${message.author.name}`
}

export function formatTaskGroupLine(group: BotGroup): string {
  const task = group.task
  const taskText = task ? `task=${task.taskId} template=${task.template.name}@${task.template.version}` : 'task=(owner room)'
  return `${group.id}  ${JSON.stringify(group.name)}  ${taskText}  revision=${group.revision}  reply=${replyModeText(group)}  members=${group.members.length}`
}

export function formatTaskGroupList(groups: readonly BotGroup[]): string {
  if (groups.length === 0) return 'No task groups.'
  return [groups.map(formatTaskGroupLine).join('\n'), '', 'Show one with: orca group show --group <id>'].join('\n')
}

function formatMessage(message: BotGroupMessage): string[] {
  const lines = [`#${message.sequence} ${authorText(message)}: ${oneLine(message.text, 400)}`]
  for (const turn of message.turns) {
    const outcome = turn.error
      ? `error: ${oneLine(turn.error, 100)}`
      : turn.reply
        ? `reply: ${oneLine(turn.reply, 240)}`
        : turn.revoked
          ? 'revoked'
          : 'pending/no saved reply'
    lines.push(`   ↳ ${turn.botName} (${turn.botId}): ${outcome}`)
  }
  return lines
}

/** Human-readable, deliberately lossy view; `--json` is the lossless form. */
export function formatTaskGroupTranscript(transcript: BotGroupTranscript): string {
  const group = transcript.group
  const task = group.task
  const members = group.members.map((member) => {
    const bound = group.members.find((entry) => entry.botId === member.botId)
    return bound ? `${member.botId} (session ${member.sessionId})` : member.botId
  })
  const lines = [
    `Task group ${group.id} ${JSON.stringify(group.name)}`,
    `task: ${task?.taskId ?? '(none)'}  template: ${task ? `${task.template.name}@${task.template.version}` : '(none)'}`,
    `revision: ${group.revision}  reply mode: ${replyModeText(group)}  members: ${members.join(', ')}`,
    `taskCardSha256: ${task?.taskCardSha256 ?? '(none)'}`,
    `approvedBy: ${task?.approval.approvedBy ?? '(none)'} at ${task?.approval.approvedAt ?? '(none)'}`,
    `messages in this page: ${transcript.messages.length}${transcript.hasEarlier ? ' (earlier messages exist; use --before)' : ''}`,
    ''
  ]
  for (const message of transcript.messages) lines.push(...formatMessage(message))
  return lines.join('\n')
}

export function formatTaskGroupSend(message: BotGroupMessage): string {
  const turns = message.turns.map((turn) => `${turn.botName}(${turn.botId})`).join(', ') || 'none'
  return `Sent message ${message.id} as post #${message.sequence}. Addressed to: ${turns}.`
}
