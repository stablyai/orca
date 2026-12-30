// What a move says about what stands in its way, and about what stays behind.
import { translate } from '@/i18n/i18n'
import type { BotSettingsPage } from '@/lib/bots/settings/bot-settings-place'
import type { BotAgent } from '#shared/bots/core/bot-record-schemas'
import type {
  BotMoveContents,
  BotMoveLeftover,
  BotMoveProblem,
  BotMoveStep
} from '#shared/bots/moving/bot-move'
import { formatBytesOneDecimal } from '#shared/text/format-bytes'
import { botAgentLabel } from '../../core/bot-presentation'

const NAMES_SHOWN = 3

/** The first few names; a long list ends in "…". */
function shortNames(names: readonly string[] | undefined): string | undefined {
  return names?.length
    ? `${names.slice(0, NAMES_SHOWN).join(', ')}${names.length > NAMES_SHOWN ? '…' : ''}`
    : undefined
}

type RowText = { title: string; detail?: string }

export function botMoveProblemText(
  problem: BotMoveProblem,
  { agent, computer }: { agent: BotAgent; computer: string }
): RowText {
  const detail = shortNames(problem.names)
  switch (problem.code) {
    case 'unreachable':
      return {
        title: translate('bots.move.unreachable', 'Can’t reach {{computer}}', { computer }),
        detail: translate('bots.move.unreachableDetail', 'Check that Orca is running there')
      }
    case 'outdated':
      return {
        title: translate('bots.move.outdated', 'Orca is out of date'),
        detail: translate('bots.move.outdatedDetail', 'Update {{computer}} first', { computer })
      }
    case 'store-mismatch':
      return {
        title: translate('bots.move.storeMismatch', 'Different Orca versions'),
        detail: translate(
          'bots.move.storeMismatchDetail',
          'Update both computers to the same version'
        )
      }
    case 'bots-off':
      return {
        title: translate('bots.move.botsOff', 'Bots are off'),
        detail: translate('bots.move.botsOffDetail', 'Turn them on on {{computer}} first', {
          computer
        })
      }
    case 'agent-missing':
      return {
        title: translate('bots.move.agentMissing', '{{agent}} isn’t installed', {
          agent: botAgentLabel(agent)
        }),
        detail: translate('bots.move.agentMissingDetail', 'Install it on {{computer}} first', {
          computer
        })
      }
    case 'already-moving':
      return { title: translate('bots.move.alreadyMoving', 'Already moving') }
    case 'workers-running':
      return {
        title: translate('bots.move.workersRunning', 'Workers are still running'),
        detail
      }
    case 'unpushed-workspaces':
      return {
        title: translate('bots.move.unpushed', 'Work that isn’t pushed yet'),
        detail
      }
    case 'secrets-in-home':
      return {
        title: translate('bots.move.secrets', 'Keys in its files. Take them out first'),
        detail
      }
    case 'too-large':
      return { title: translate('bots.move.tooLarge', 'Its files are too large to move') }
  }
}

/** "12.0 MB · 8 chats, 23 items, memory and skills". */
export function botMoveContentsText({ bytes, chats, items }: BotMoveContents): string {
  return translate(
    'bots.move.contentsDetail',
    '{{size}} · {{chats}}, {{items}}, memory and skills',
    {
      size: formatBytesOneDecimal(bytes),
      chats: translate('bots.move.chats', '{{count}} chats', {
        count: chats,
        defaultValue_one: '{{count}} chat'
      }),
      items: translate('bots.move.items', '{{count}} items', {
        count: items,
        defaultValue_one: '{{count}} item'
      })
    }
  )
}

export function botMoveSchedulesText(count: number): string {
  return translate('bots.move.schedules', '{{count}} schedules', {
    count,
    defaultValue_one: '{{count}} schedule'
  })
}

/** `from` names the computer the bot returns from, `here` that it returns to this one. */
export function botMoveStepText(
  step: BotMoveStep,
  computer: string,
  { from, here = false }: { from?: string; here?: boolean } = {}
): string {
  if (step === 'stop' && from !== undefined) {
    return translate('bots.move.step.stopOn', 'Stop work on {{computer}}', { computer: from })
  }
  if (step === 'install' && here) {
    return translate('bots.move.step.installHere', 'Set up here')
  }
  switch (step) {
    case 'stop':
      return translate('bots.move.step.stop', 'Stop its work')
    case 'pack':
      return translate('bots.move.step.pack', 'Pack')
    case 'send':
      return translate('bots.move.step.send', 'Send')
    case 'install':
      return translate('bots.move.step.install', 'Set up on {{computer}}', { computer })
    case 'start':
      return translate('bots.move.step.start', 'Start')
  }
}

const CONNECTORS = {
  slack: 'Slack',
  linear: 'Linear',
  github: 'GitHub',
  google: 'Google',
  discord: 'Discord',
  teams: 'Microsoft Teams',
  telegram: 'Telegram',
  lark: 'Lark'
} as const

/** `page` is where its owner redoes it; `automations` is the bot's own list. */
export type BotMoveLeftoverText = RowText & { page?: BotSettingsPage | 'automations' }

export function botMoveLeftoverText({ code, names }: BotMoveLeftover): BotMoveLeftoverText {
  const detail = shortNames(names)
  switch (code) {
    case 'slack':
    case 'linear':
    case 'github':
    case 'google':
    case 'discord':
    case 'teams':
    case 'telegram':
    case 'lark':
      return {
        title: CONNECTORS[code],
        detail: translate('bots.move.left.connectorDetail', 'Connect it again'),
        page: 'connectors'
      }
    case 'tool-keys':
      return {
        title: translate('bots.move.left.toolKeys', 'Tool sign-ins and keys'),
        detail,
        page: 'tools'
      }
    case 'projects':
      return { title: translate('bots.move.left.projects', 'Projects'), detail, page: 'skills' }
    case 'event-automations':
      return {
        title: translate('bots.move.left.eventAutomations', 'Event automations'),
        detail,
        page: 'automations'
      }
    case 'computer-automations':
      return {
        title: translate('bots.move.left.computerAutomations', 'Schedules that stay off'),
        detail: translate(
          'bots.move.left.computerAutomationsDetail',
          'Scripts for the old computer: {{names}}',
          { names: detail ?? '' }
        ),
        page: 'automations'
      }
    case 'workspaces':
      return {
        title: translate('bots.move.left.workspaces', 'Workspaces stay in its old folder'),
        detail
      }
    case 'shares':
      return { title: translate('bots.move.left.shares', 'Sharing'), page: 'sharing' }
    case 'other-chats':
      return {
        title: translate('bots.move.left.otherChats', 'Chats that can’t move'),
        detail
      }
  }
}
