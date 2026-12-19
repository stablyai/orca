import type { CommandSpec } from '../discovery/command-spec'
import { CLI_GLOBAL_FLAGS as GLOBAL_FLAGS } from '../../shared/cli/cli-argument-boundary'

export const BOT_LOOK_AROUND_SET_SPEC: CommandSpec = {
  path: ['bot', 'look-around', 'set'],
  hidden: true,
  summary:
    'Change what a bot looks for, how often, which agent it uses, or turn Look around on or off',
  usage:
    'orca bot look-around set [--bot <name>] [--on|--off] [--every every-4h|every-2h|twice-daily|mornings] [--weekdays-only|--every-day] [--focus <text>] [--agent claude|codex|antigravity|hermes|pi|bot [--model <id>] [--effort <level>]] [--json]',
  allowedFlags: [
    ...GLOBAL_FLAGS,
    'bot',
    'on',
    'off',
    'every',
    'weekdays-only',
    'every-day',
    'agent',
    'model',
    'effort',
    'focus'
  ],
  booleanFlags: ['on', 'off', 'weekdays-only', 'every-day'],
  // Global --focus is a boolean; here it takes text, so `--focus "a b"` and `--focus ""` work.
  valueFlags: ['focus'],
  notes: [
    'Run from a bot’s chat it changes that bot; the chat shows what changed.',
    '--agent claude|codex|antigravity|hermes|pi sets only the Look around launch, so a bot on any agent can look around; --agent bot restores the bot’s setup (for supported Look around agents). --model and --effort require an explicit --agent (including routed local models). With --json the response includes all saved settings.',
    '--focus "" clears it, so the bot looks for anything waiting on its owner.'
  ]
}
