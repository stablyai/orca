import type { Bot } from '#shared/bot-types'
import type { BotGroup } from '#shared/bots/groups/bot-group'
import type { BotRef } from '@/lib/bot-hosts'

/** A picked contact as a draft keeps it: named, so it still shows before it is listed, or once gone. */
export type StartPageContactPick = BotRef & { kind: 'bot' | 'group'; name: string }

/** A bot or a group: someone to talk to who brings their own agent and folder. */
export type StartPageContact = StartPageContactPick & {
  key: string
  /** Its host answers and it isn't paused. */
  ready: boolean
  paused: boolean
  /** The bot itself, or the group's bots. */
  members: readonly Bot[]
  source: { bot: Bot } | { group: BotGroup }
}
