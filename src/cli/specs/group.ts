import type { CommandSpec } from '../discovery/command-spec'
import { CLI_GLOBAL_FLAGS as GLOBAL_FLAGS } from '../../shared/cli/cli-argument-boundary'

export const GROUP_COMMAND_SPECS: CommandSpec[] = [
  {
    path: ['group', 'model'],
    summary: 'Show or change the model for bots in an existing group chat',
    usage:
      'orca group model <group> [--bot <name|id> | --all] [--model <model> | --reset] [--thread <thread-id>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'group', 'bot', 'model', 'reset', 'all', 'thread'],
    booleanFlags: ['reset', 'all'],
    positionalArgs: ['group'],
    notes: [
      '<group> matches a group chat by its id or name (case-insensitive).',
      'Without --model or --reset, lists each bot in the group, its effective model, and whether it comes from a group override, bot default (bot.json / Settings), inherited chat default, or agent default.',
      'Pass --bot <name|id> --model <model> to override one bot in that group session (or --all --model <model> for every local bot in the group).',
      'Pass --reset to clear the group override so the bot inherits its bot.json / Settings / user default model again.',
      'Use --thread <thread-id> to inspect or update a specific thread room in the group.'
    ],
    examples: [
      'orca group model "Engineering"',
      'orca group model "Engineering" --bot pepe --model kimi-k3.1-pro',
      'orca group model "Engineering" --bot pepe --reset',
      'orca group model "Engineering" --all --model claude-sonnet-4-6 --json'
    ]
  }
]
