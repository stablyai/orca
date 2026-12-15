import { DINGTALK_CALENDARS_COMMAND } from '../../shared/bots/bot-dingtalk'
import { CLI_GLOBAL_FLAGS as GLOBAL_FLAGS } from '../../shared/cli/cli-argument-boundary'
import type { CommandSpec } from '../discovery/command-spec'

export const BOT_DINGTALK_COMMAND_SPECS: CommandSpec[] = [
  {
    path: ['bot', 'dingtalk', 'calendars'],
    summary: 'List calendars visible to the DingTalk CLI account on this computer',
    usage: `${DINGTALK_CALENDARS_COMMAND} [--json]`,
    allowedFlags: [...GLOBAL_FLAGS],
    notes: [
      'Run from a bot responding to its owner in Orca desktop with DingTalk CLI enabled in Connectors.'
    ]
  }
]
