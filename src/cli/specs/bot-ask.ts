import type { CommandSpec } from '../discovery/command-spec'
import { CLI_GLOBAL_FLAGS as GLOBAL_FLAGS } from '../../shared/cli/cli-argument-boundary'
import { BOT_ASK_MAX_TIMEOUT_MS } from '../../shared/bots/bot-ask-result'

export const BOT_ASK_COMMAND_SPECS: CommandSpec[] = [
  {
    path: ['bot', 'ask'],
    summary: 'Ask a bot a one-shot prompt and wait for its final answer',
    rootHelp: {
      section: 'Bots',
      summary: 'Ask a bot a one-shot prompt and wait for its final answer'
    },
    usage: 'orca bot ask --bot <name> [--ephemeral] [--timeout <seconds>] [--json] <prompt>',
    allowedFlags: [...GLOBAL_FLAGS, 'bot', 'prompt', 'ephemeral', 'timeout'],
    booleanFlags: ['ephemeral'],
    positionalArgs: ['prompt'],
    notes: [
      'Runs a single isolated background turn using the bot’s configured agent, model, permissions, and MCP tools without interrupting its Home Chat.',
      'Pass --ephemeral to delete the disposable session once the answer is returned.',
      `--timeout waits in seconds (default 60, at most ${BOT_ASK_MAX_TIMEOUT_MS / 1000}).`,
      'Exits 0 when done/success, 2 when timed_out, and 1 when refused or failed.'
    ],
    examples: ['orca bot ask --bot "Scout" --ephemeral --timeout 120 --json "Summarize open PRs"']
  }
]
