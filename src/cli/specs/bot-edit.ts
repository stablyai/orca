import type { CommandSpec } from '../discovery/command-spec'
import { CLI_GLOBAL_FLAGS as GLOBAL_FLAGS } from '../../shared/cli/cli-argument-boundary'

export const BOT_EDIT_COMMAND_SPECS: CommandSpec[] = [
  {
    path: ['bot', 'edit'],
    summary: 'Change a bot’s name, agent, model, permissions, schedules or notification settings',
    usage:
      'orca bot edit --bot <name|id> [--name <name>] [--agent <agent>] [--model <model>] [--effort <level>] [--clear-launch] [--permission-mode <mode>] [--pause|--resume] [--notify <kind>]... [--no-notify <kind>]... [--skill-project <repo>]... [--clear-skill-projects] [--look-around on|off] [--look-around-every <preset>] [--look-around-focus <text>] [--look-around-weekdays-only|--every-day] [--tidy-up on|off] [--tidy-up-every <preset>] [--items-stale <3|5|7|14|never>] [--slack-mirror on|off] [--sidebar-order <n>] [--json]',
    allowedFlags: [
      ...GLOBAL_FLAGS,
      'bot',
      'name',
      'agent',
      'model',
      'effort',
      'clear-launch',
      'permission-mode',
      'pause',
      'resume',
      'notify',
      'no-notify',
      'skill-project',
      'clear-skill-projects',
      'look-around',
      'look-around-every',
      'look-around-focus',
      'look-around-weekdays-only',
      'every-day',
      'tidy-up',
      'tidy-up-every',
      'items-stale',
      'slack-mirror',
      'sidebar-order'
    ],
    booleanFlags: [
      'clear-launch',
      'pause',
      'resume',
      'clear-skill-projects',
      'look-around-weekdays-only',
      'every-day'
    ],
    repeatableFlags: ['notify', 'no-notify', 'skill-project'],
    notes: [
      'Run it from a bot’s chat; the host checks which fields only your owner may change.',
      '--model and --effort set the bot’s next-chat launch. --effort needs --model; --clear-launch returns it to the native chat defaults.',
      '--notify kinds: needs-permission, task-complete, could-not-finish. --no-notify turns one off.',
      '--skill-project takes a repo id `orca repo list` shows; repeat it, or pass --clear-skill-projects.',
      '--permission-mode, Who can ask members and --slack-mirror are owner-only and refused when a bot runs it.',
      '--items-stale is 3, 5, 7, 14 or never. --sidebar-order is a non-negative integer.'
    ],
    examples: [
      'orca bot edit --bot ranger --model deepseek-v4.1-flash --effort high',
      'orca bot edit --bot ranger --pause',
      'orca bot edit --bot ranger --look-around on --look-around-every twice-daily',
      'orca bot edit --bot ranger --skill-project id:<repo-id>'
    ]
  }
]
