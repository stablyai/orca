import { CLI_GLOBAL_FLAGS } from '../../shared/cli/cli-argument-boundary'
import type { CommandSpec } from '../discovery/command-spec'

export const FEISHU_COMMAND_SPECS: CommandSpec[] = [
  {
    path: ['feishu', 'bot'],
    summary: "Turn a bot's Feishu and Lark automation triggers on or off",
    usage: 'orca feishu bot <bot> --on|--off [--profile <name>] [--json]',
    allowedFlags: [...CLI_GLOBAL_FLAGS, 'bot', 'on', 'off', 'profile'],
    booleanFlags: ['on', 'off'],
    positionalArgs: ['bot'],
    notes: [
      'Install lark-cli and sign in as a user on the Orca host with search:message and im:message:readonly.',
      'Owner only. --profile sets the default for the bot. A rule can select a profile with account=.'
    ],
    examples: ['orca feishu bot Scout --on', 'orca feishu bot Scout --off']
  }
]
