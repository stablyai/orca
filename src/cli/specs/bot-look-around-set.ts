import type { CommandSpec } from '../discovery/command-spec'
import { CLI_GLOBAL_FLAGS as GLOBAL_FLAGS } from '../../shared/cli/cli-argument-boundary'

export const BOT_LOOK_AROUND_SET_SPEC: CommandSpec = {
  path: ['bot', 'look-around', 'set'],
  hidden: true,
  summary: 'Change what a bot looks for, how often, or turn Look around on or off',
  usage:
    'orca bot look-around set [--bot <name>] [--on|--off] [--every every-4h|every-2h|twice-daily|mornings|custom] [--interval <30m|1h|2h|…>] [--from <HH:MM>] [--to <HH:MM>] [--tz <IANA zone>] [--weekdays-only|--every-day] [--focus <text>] [--json]',
  allowedFlags: [
    ...GLOBAL_FLAGS,
    'bot',
    'on',
    'off',
    'every',
    'interval',
    'from',
    'to',
    'tz',
    'weekdays-only',
    'every-day',
    'focus'
  ],
  booleanFlags: ['on', 'off', 'weekdays-only', 'every-day'],
  // Global --focus is a boolean; here it takes text, so `--focus "a b"` and `--focus ""` work.
  valueFlags: ['focus'],
  notes: [
    'Run from a bot’s chat it changes that bot; the chat shows what changed.',
    '--focus "" clears it, so the bot looks for anything waiting on its owner.',
    '--every custom looks every --interval (30m to 12h, e.g. 30m, 90m, 2h; default 1h) from --from to --to (24-hour times, default 09:00 and 18:00), same day. --to must be after --from. --interval, --from and --to change only what they name.',
    '--tz is the IANA zone the hours are read in, e.g. Asia/Shanghai. Pass the owner’s zone: this chat runs on the bot’s host, whose clock may differ from theirs. Without it the zone already saved stays; a setting saved without one reads the host’s clock.',
    'The presets keep their hours: every-4h and every-2h look 8 AM to 8 PM, twice-daily at 8 AM and 1 PM, mornings at 8 AM.',
    'Each bot starts its looks up to 20 minutes after those times, so they don’t all start at once.'
  ]
}
