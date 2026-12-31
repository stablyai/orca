// The bot's first turn on its new computer: where it is now, what changed, what its owner redoes.
import type { BotMoveLeftover } from '#shared/bots/moving/bot-move'
import type { BotMoveHeldMail } from './bot-move-package-records'

/** Kept in the home, so the facts survive a first turn that can't start. */
export const BOT_MOVE_NOTE_FILE = 'MOVED.md'

const LEFTOVERS: Record<BotMoveLeftover['code'], string> = {
  slack: 'Slack: connect again',
  linear: 'Linear: connect again',
  github: 'GitHub: connect again',
  google: 'Google: sign in and allow the accounts again',
  discord: 'Discord: connect again',
  teams: 'Microsoft Teams: connect again',
  telegram: 'Telegram: connect again',
  lark: 'Feishu/Lark: connect again',
  'tool-keys': 'Tools: paste the saved keys or sign in again',
  projects: 'Linked projects and their skills: link again',
  'event-automations': 'Automations that start on events: create again',
  'computer-automations': 'Schedules left off because they use something from the old computer',
  workspaces: 'Workspaces in the old home folder: they stay on the old computer',
  shares: 'Teammates: share again, then turn on the schedules made for them',
  'other-chats': 'Chats that stay in their agent’s own history on the old computer'
}

export function botMoveNote(input: {
  source: string
  home: string
  numbers: Record<number, number>
  numbersNote: string | null
  leftovers: readonly BotMoveLeftover[]
  held: BotMoveHeldMail
}): string {
  const renumbered = Object.entries(input.numbers).filter(([from, to]) => Number(from) !== to)
  return [
    `You moved here from ${input.source}; you no longer exist there. Your home is now ${input.home}, and your memory, skills, items and chats came with you. Paths, tools and shells from ${input.source} may not exist here: check before you use one.`,
    ...(renumbered.length
      ? [
          `Your items have new numbers here: ${renumbered.map(([from, to]) => `#${from} is #${to}`).join(', ')}.${input.numbersNote ? ` This list is kept in ${input.numbersNote}.` : ''}`
        ]
      : []),
    ...(input.leftovers.length
      ? [
          [
            'What did not come along (your owner sees this list too):',
            ...input.leftovers.map(
              ({ code, names }) =>
                `- ${LEFTOVERS[code]}${names?.length ? ` (${names.join(', ')})` : ''}`
            )
          ].join('\n')
        ]
      : []),
    ...(input.held.length
      ? [
          [
            `Mail that was waiting for you on ${input.source}; a reply can't go back through it:`,
            ...input.held.map(
              (mail) =>
                `From ${mail.from} (${mail.type}, ${mail.at}): ${mail.subject}\n${mail.body}`
            )
          ].join('\n\n')
        ]
      : [])
  ].join('\n\n')
}
