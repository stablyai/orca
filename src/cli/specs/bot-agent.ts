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
      'Shows the bot’s default agent for new chats and its configured fallbackAgents order (with per-entry models).'
    ]
  },
  {
    path: ['bot', 'agent', 'set'],
    summary: "Set a bot's default agent/model and/or fallback order",
    usage:
      'orca bot agent set --bot <name> [--agent <agent>] [--model <model>] [--fallback <agent[:model],...>] [--clear-fallback] [--yes] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'bot', 'agent', 'model', 'fallback', 'clear-fallback', 'yes'],
    booleanFlags: ['clear-fallback', 'yes'],
    notes: [
      ...BOT_NOTES,
      'Default agent changes apply only to new chats created after the change; existing chats keep their current agent.',
      'Use --fallback claude:claude-opus-5-5,omp:zai/glm-5.4 to set fallback order with optional models, or --clear-fallback to clear it.',
      'When changing --agent from a bot’s chat, shows an owner confirmation card; updating --fallback requires an owner shell.'
    ]
  }
]
