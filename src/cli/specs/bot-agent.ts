import type { CommandSpec } from '../discovery/command-spec'
import { CLI_GLOBAL_FLAGS as GLOBAL_FLAGS } from '../../shared/cli/cli-argument-boundary'

const BOT_NOTES = ['A bot lives on the computer that runs the command, in ~/.orca/bots/<name>.']

export const BOT_AGENT_COMMAND_SPECS: CommandSpec[] = [
  {
    path: ['bot', 'chat', 'set-agent'],
    summary: "Switch an existing bot chat's agent and optional model",
    usage:
      'orca bot chat set-agent --chat <id> --agent <agent> [--model <model>] [--bot <name>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'bot', 'chat', 'agent', 'model'],
    notes: [
      ...BOT_NOTES,
      'Switches an idle chat immediately and writes a switch marker to the timeline; the next turn receives prior conversation context as a handoff summary.',
      'Only affects the named chat without changing the bot’s default agent.'
    ],
    examples: [
      'orca bot chat set-agent --bot "Pull request review" --chat chat:orca_session_id:2f9e... --agent codex --model gpt-5'
    ]
  },
  {
    path: ['bot', 'agent', 'show'],
    summary: "Show a bot's default agent, model, and fallback order",
    usage: 'orca bot agent show [--bot <name>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'bot'],
    notes: [
      ...BOT_NOTES,
      'Shows the bot’s default agent for new chats and its configured fallbackAgents order.'
    ]
  },
  {
    path: ['bot', 'agent', 'set'],
    summary: "Set a bot's default agent and optional model for new chats",
    usage: 'orca bot agent set --agent <agent> [--model <model>] [--bot <name>] [--yes] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'bot', 'agent', 'model', 'yes'],
    booleanFlags: ['yes'],
    notes: [
      ...BOT_NOTES,
      'Applies only to new chats created after the change; existing chats keep their current agent.',
      'When run from a bot’s chat, shows an owner confirmation card like `orca bot create --offer`; from an owner shell, confirm with --yes.'
    ]
  }
]
