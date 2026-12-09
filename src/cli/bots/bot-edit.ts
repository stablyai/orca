// `orca bot edit`: the CLI surface for the fields `bots.update` already accepts. Fields the host
// reserves for the owner (Who can ask, permissions, Slack mirroring) are refused there.
import {
  AGENT_CHAT_PERMISSION_MODES,
  isAgentChatPermissionMode,
  type AgentChatPermissionMode
} from '../../shared/agent-launch/permissions/agent-chat-permission-mode'
import type { Bot } from '../../shared/bot-types'
import type { BotUpdateParams } from '../../shared/rpc-contract/bots-params'
import {
  LOOK_AROUND_EVERY_CHOICES,
  LOOK_AROUND_FOCUS_MAX_LENGTH,
  type LookAroundEvery
} from '../../shared/bots/bot-look-around'
import { TIDY_UP_EVERY_CHOICES, type TidyUpEvery } from '../../shared/bots/bot-tidy-up'
import type { BotItemsStale } from '../../shared/bots/bot-record-schemas'
import type { CommandHandler, HandlerContext } from '../dispatch/dispatch'
import {
  getOptionalNonNegativeIntegerFlag,
  getOptionalStringFlag,
  getRepeatedStringFlag
} from '../arguments/flags'
import { printResult } from '../output/command-result-output'
import { RuntimeClientError } from '../runtime/connection/types'
import { callBots, findBot, formatBot } from './bot'

type Updates = BotUpdateParams['updates']
type Flags = HandlerContext['flags']

const NOTIFICATIONS = {
  'needs-permission': 'needsPermission',
  'task-complete': 'taskComplete',
  'could-not-finish': 'couldNotFinish'
} as const

function onOff(value: string | undefined, name: string): boolean | undefined {
  if (value === undefined) {
    return undefined
  }
  if (value === 'on' || value === 'true') {
    return true
  }
  if (value === 'off' || value === 'false') {
    return false
  }
  throw new RuntimeClientError('invalid_argument', `--${name} must be on or off`)
}

function permissionMode(value: string): AgentChatPermissionMode | null {
  if (value === 'default') {
    return null
  }
  if (!isAgentChatPermissionMode(value)) {
    throw new RuntimeClientError(
      'invalid_argument',
      `--permission-mode is one of: ${AGENT_CHAT_PERMISSION_MODES.join(', ')}, default`
    )
  }
  return value
}

function notifications(flags: Flags, bot: Bot): Updates['notifications'] {
  const on = getRepeatedStringFlag(flags, 'notify')
  const off = getRepeatedStringFlag(flags, 'no-notify')
  if (on.length === 0 && off.length === 0) {
    return undefined
  }
  const next = { ...bot.notifications }
  for (const name of on) {
    const key = NOTIFICATIONS[name as keyof typeof NOTIFICATIONS]
    if (!key) {
      throw new RuntimeClientError(
        'invalid_argument',
        `--notify is one of: ${Object.keys(NOTIFICATIONS).join(', ')}`
      )
    }
    next[key] = true
  }
  for (const name of off) {
    const key = NOTIFICATIONS[name as keyof typeof NOTIFICATIONS]
    if (!key) {
      throw new RuntimeClientError(
        'invalid_argument',
        `--no-notify is one of: ${Object.keys(NOTIFICATIONS).join(', ')}`
      )
    }
    next[key] = false
  }
  return next
}

export const BOT_EDIT_HANDLERS: Record<string, CommandHandler> = {
  'bot edit': async ({ flags, client, json }) => {
    const selector = getOptionalStringFlag(flags, 'bot')
    if (!selector) {
      throw new RuntimeClientError('invalid_argument', 'Missing --bot')
    }
    const bot = await findBot(client, selector)
    const updates: Updates = {}

    const name = getOptionalStringFlag(flags, 'name')
    if (name !== undefined) {
      updates.name = name
    }
    const agent = getOptionalStringFlag(flags, 'agent')
    if (agent !== undefined) {
      updates.agent = agent as Bot['agent']
    }

    if (flags.has('clear-launch')) {
      updates.launch = null
    } else {
      const model = getOptionalStringFlag(flags, 'model')
      const effort = getOptionalStringFlag(flags, 'effort')
      if (effort !== undefined && model === undefined) {
        throw new RuntimeClientError('invalid_argument', '--effort requires --model.')
      }
      if (model !== undefined || effort !== undefined) {
        updates.launch = {
          ...(model !== undefined ? { model } : {}),
          ...(effort !== undefined ? { options: { effort } } : {})
        }
      }
    }

    const mode = getOptionalStringFlag(flags, 'permission-mode')
    if (mode !== undefined) {
      updates.permissionMode = permissionMode(mode)
    }

    if (flags.has('pause') && flags.has('resume')) {
      throw new RuntimeClientError('invalid_argument', 'Pass --pause or --resume, not both.')
    }
    if (flags.has('pause')) {
      updates.paused = true
    }
    if (flags.has('resume')) {
      updates.paused = false
    }

    const notify = notifications(flags, bot)
    if (notify !== undefined) {
      updates.notifications = notify
    }

    const skillProjects = getRepeatedStringFlag(flags, 'skill-project')
    if (flags.has('clear-skill-projects')) {
      updates.skillProjects = []
    } else if (skillProjects.length > 0) {
      updates.skillProjects = skillProjects
    }

    const lookAround: NonNullable<Updates['lookAround']> = {}
    const lookOn = onOff(getOptionalStringFlag(flags, 'look-around'), 'look-around')
    if (lookOn !== undefined) {
      lookAround.on = lookOn
    }
    const every = getOptionalStringFlag(flags, 'look-around-every')
    if (every !== undefined) {
      if (!LOOK_AROUND_EVERY_CHOICES.includes(every as LookAroundEvery)) {
        throw new RuntimeClientError(
          'invalid_argument',
          `--look-around-every is one of: ${LOOK_AROUND_EVERY_CHOICES.join(', ')}`
        )
      }
      lookAround.every = every as LookAroundEvery
    }
    const focus = getOptionalStringFlag(flags, 'look-around-focus')
    if (focus !== undefined) {
      if (focus.length > LOOK_AROUND_FOCUS_MAX_LENGTH) {
        throw new RuntimeClientError('invalid_argument', 'Look-around focus is too long.')
      }
      lookAround.focus = focus
    }
    if (flags.has('look-around-weekdays-only')) {
      lookAround.weekdaysOnly = true
    }
    if (flags.has('every-day')) {
      lookAround.weekdaysOnly = false
    }
    if (Object.keys(lookAround).length > 0) {
      updates.lookAround = lookAround
    }

    const tidyUp: NonNullable<Updates['tidyUp']> = {}
    const tidyOn = onOff(getOptionalStringFlag(flags, 'tidy-up'), 'tidy-up')
    if (tidyOn !== undefined) {
      tidyUp.on = tidyOn
    }
    const tidyEvery = getOptionalStringFlag(flags, 'tidy-up-every')
    if (tidyEvery !== undefined) {
      if (!TIDY_UP_EVERY_CHOICES.includes(tidyEvery as TidyUpEvery)) {
        throw new RuntimeClientError(
          'invalid_argument',
          `--tidy-up-every is one of: ${TIDY_UP_EVERY_CHOICES.join(', ')}`
        )
      }
      tidyUp.every = tidyEvery as TidyUpEvery
    }
    if (Object.keys(tidyUp).length > 0) {
      updates.tidyUp = tidyUp
    }

    const stale = getOptionalStringFlag(flags, 'items-stale')
    if (stale !== undefined) {
      if (stale !== 'never' && !['3', '5', '7', '14'].includes(stale)) {
        throw new RuntimeClientError('invalid_argument', '--items-stale is 3, 5, 7, 14 or never')
      }
      updates.itemsStale = (stale === 'never' ? 'never' : Number(stale)) as BotItemsStale
    }

    const slackMirror = onOff(getOptionalStringFlag(flags, 'slack-mirror'), 'slack-mirror')
    if (slackMirror !== undefined) {
      updates.slackMirror = slackMirror
    }

    const order = getOptionalNonNegativeIntegerFlag(flags, 'sidebar-order')
    if (order !== undefined) {
      updates.sidebarOrder = order
    }

    if (Object.keys(updates).length === 0) {
      throw new RuntimeClientError('invalid_argument', 'Nothing to edit; pass at least one flag.')
    }

    const result = await callBots<{ bot: Bot }>(client, 'bots.update', {
      botId: bot.id,
      updates
    })
    printResult(result, json, (value) => `${formatBot(value.bot)}\nUpdated.`)
  }
}
