import { LOCAL_COMMAND_FLAGS } from '../arguments/args'
import type { CommandSpec } from '../discovery/command-spec'

export const USAGE_COMMAND_SPECS: CommandSpec[] = [
  {
    path: ['usage'],
    summary: 'Show agent usage limits, reset times and pace on this Orca host',
    rootHelp: { section: 'Accounts', summary: 'Show agent usage limits, reset times and pace' },
    usage: 'orca usage [--json]',
    allowedFlags: [...LOCAL_COMMAND_FLAGS],
    notes: [
      'Lists the active account of each provider with every window the Usage view shows: 5h session, 7d weekly, monthly and named pools. `orca account list --json` has the readings of saved inactive accounts.',
      'Pace compares what is left with an even spend across the window; within 5 points is `on_pace`. It is null when the reset time or window length is unknown, or the reset has passed.',
      'An `error` beside windows means the latest refresh failed and they hold the last reading; check `updatedAt`. A provider that is not set up, or whose first read is still running, is left out.'
    ],
    examples: ['orca usage', 'orca usage --json']
  }
]
