import { CLI_GLOBAL_FLAGS as GLOBAL_FLAGS } from '../../shared/cli/cli-argument-boundary'
import type { CommandSpec } from '../discovery/command-spec'

const BOT_NOTES = ['A bot lives on the computer that runs the command, in ~/.orca/bots/<name>.']

export const BOT_MODEL_COMMAND_SPECS: CommandSpec[] = [
  {
    path: ['bot', 'model', 'set'],
    summary: "Change the model a bot's new chats start on",
    usage: 'orca bot model set --bot <name> --model <id> [--effort <level>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'bot', 'model', 'effort'],
    notes: [
      ...BOT_NOTES,
      "It changes the bot's saved launch, the same setting Bot settings -> Agent and model changes, so its next chats start on that model; the current chats are not restarted.",
      "--model takes a provider model id (gemini-4-hydrogen-medium, claude-opus-5-5) or a listed model's label. An unknown one is refused, with the closest listed models when the host has a catalog.",
      'A new model starts its options afresh; --effort picks one of its listed efforts (low, medium, high…).'
    ]
  },
  {
    path: ['bot', 'model', 'get'],
    summary: "Show the model a bot's new chats start on",
    usage: 'orca bot model get --bot <name> [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'bot'],
    notes: [
      ...BOT_NOTES,
      'It reads the bot the way `orca bot list` does; with none set, its chats follow the native chat defaults.'
    ]
  }
]
