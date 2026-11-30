import type { CommandSpec } from '../discovery/command-spec'
import { CLI_GLOBAL_FLAGS as GLOBAL_FLAGS } from '../../shared/cli/cli-argument-boundary'

export const BOT_SUGGESTION_COMMAND_SPECS: CommandSpec[] = [
  {
    path: ['bot', 'suggestions', 'list'],
    hidden: true,
    summary: 'List a bot’s Look-around suggestions, or every bot’s, without marking them seen',
    usage:
      'orca bot suggestions list [--bot <name> | --all] [--status open|started|dismissed|all] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'bot', 'all', 'status'],
    notes: [
      'Without --bot or --all, lists the bot whose chat runs it. Lists bots whose Look around is off too.'
    ]
  },
  {
    path: ['bot', 'suggestions', 'dismiss'],
    hidden: true,
    summary: 'Dismiss Look-around suggestions by id, as the owner’s Dismiss does',
    usage: 'orca bot suggestions dismiss <id>... [--bot <name>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'id', 'bot'],
    positionalArgs: ['id'],
    variadicPositional: true,
    repeatableFlags: ['id'],
    notes: [
      'An id may be a unique prefix of at least 4 characters. Without --bot, the bot is found from the id.',
      'Exits non-zero when an id is not found or matches more than one suggestion.'
    ]
  }
]
