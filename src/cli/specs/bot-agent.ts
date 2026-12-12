import type { CommandSpec } from '../discovery/command-spec'
import { CLI_GLOBAL_FLAGS as GLOBAL_FLAGS } from '../../shared/cli/cli-argument-boundary'

const BOT_NOTES = ['A bot lives on the computer that runs the command, in ~/.orca/bots/<name>.']

export const BOT_AGENT_COMMAND_SPECS: CommandSpec[] = [
  {
    path: ['bot', 'chat', 'set-agent'],
    summary: "Switch an existing bot chat's agent and optional model/effort",
    usage:
      'orca bot chat set-agent --chat <id> --agent <agent> [--model <model>] [--effort <effort>] [--bot <name>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'bot', 'chat', 'agent', 'model', 'effort'],
    notes: [
      ...BOT_NOTES,
      'Switches an idle chat immediately and writes a switch marker to the timeline; the next turn receives prior conversation context as a handoff summary.',
      'Only affects the named chat without changing the bot’s default agent.'
    ],
    examples: [
      'orca bot chat set-agent --bot "Pull request review" --chat chat:orca_session_id:2f9e... --agent claude --model claude-sonnet-5-5 --effort high'
    ]
  },
  {
    path: ['bot', 'agent', 'show'],
    summary: "Show a bot's default agent, model, effort, and fallback order",
    usage: 'orca bot agent show [--bot <name>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'bot'],
    notes: [
      ...BOT_NOTES,
      'Shows the bot’s default agent, model, effort for new chats and its configured fallbackAgents order (with per-entry model and effort).'
    ]
  },
  {
    path: ['bot', 'agent', 'set'],
    summary: "Set a bot's default agent/model/effort and/or fallback order",
    usage:
      'orca bot agent set --bot <name> [--agent <agent>] [--model <model>] [--effort <effort> | --clear-effort] [--fallback <agent[:model][@effort],...>] [--clear-fallback] [--yes] [--json]',
    allowedFlags: [
      ...GLOBAL_FLAGS,
      'bot',
      'agent',
      'model',
      'effort',
      'clear-effort',
      'fallback',
      'clear-fallback',
      'yes'
    ],
    booleanFlags: ['clear-effort', 'clear-fallback', 'yes'],
    notes: [
      ...BOT_NOTES,
      'Default agent changes apply only to new chats created after the change; existing chats keep their current agent.',
      'Pass --model and/or --effort with or without --agent (omitting --agent updates the bot’s current agent).',
      'Use --fallback antigravity:gemini-4-carbon@medium,omp:zai/glm-5.4 to set fallback order with optional models and efforts, or --clear-fallback to clear it.',
      'When changing --agent from a bot’s chat, shows an owner confirmation card; updating --fallback requires an owner shell.'
    ]
  }
]
