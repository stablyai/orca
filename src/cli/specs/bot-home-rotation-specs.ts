import type { CommandSpec } from '../discovery/command-spec'
import { CLI_GLOBAL_FLAGS as GLOBAL_FLAGS } from '#shared/cli/cli-argument-boundary'

export const BOT_HOME_ROTATION_COMMAND_SPECS: CommandSpec[] = [
  {
    path: ['bot', 'home-rotation', 'get'],
    summary: 'Read a bot’s automatic Home Chat rotation policy on this host',
    usage: 'orca bot home-rotation get --bot <name> [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'bot']
  },
  {
    path: ['bot', 'home-rotation', 'set'],
    summary: 'Configure automatic Home rotation; busy chats wait until idle',
    usage:
      'orca bot home-rotation set --bot <name> [--on|--off] [--daily-at HH:mm|none] [--after-turns N|none] [--context-tokens N|none] [--save-open-items yes|no] [--summarize-context yes|no] [--resume-in-progress yes|no] [--json]',
    allowedFlags: [
      ...GLOBAL_FLAGS,
      'bot',
      'on',
      'off',
      'daily-at',
      'after-turns',
      'context-tokens',
      'save-open-items',
      'summarize-context',
      'resume-in-progress'
    ],
    booleanFlags: ['on', 'off'],
    notes: [
      'Owner-authorized host/paired connection only; shared teammates are refused. Off by default. Daily time uses the bot host’s local timezone. Triggers are alternatives; unknown context never satisfies a token threshold.',
      'Uses the existing scheduler while Orca runs. Busy, queued or uncertain chats defer. save-open-items saves a bounded item index. summarize-context optionally generates a tool-free summary of bounded recent Home prose using the bot’s agent; it consumes tokens, postpones rotation on failure or changed context, and retries no sooner than 15 minutes.',
      '--resume-in-progress yes checks the previous Home’s 20 most recent working items after automatic rotation. The new Home can spend model tokens on one turn for all eligible items. Planned, paused, waiting and actively delegated items are skipped. Defaults to no and works independently of the checkpoint and summary.'
    ]
  }
]
