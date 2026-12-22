import { LOCAL_COMMAND_FLAGS } from '../arguments/args'
import type { CommandSpec } from '../discovery/command-spec'

export const USAGE_COMMAND_SPECS: CommandSpec[] = [
  {
    path: ['usage'],
    summary: 'Show agent usage limits, reset times and pace on this Orca host',
    usage: 'orca usage [--json]',
    allowedFlags: [...LOCAL_COMMAND_FLAGS],
    notes: [
      'Lists every usage window the Usage view shows (5h session, 7d weekly, monthly and named pools) for the active account of each provider, then saved inactive Claude, Codex and Antigravity accounts.',
      'Pace compares what is left with an even spend across the window: `under_pace` has more than 5 points above the expected remainder, `over_pace` more than 5 points below. It is null when the reset time is unknown or has passed (`resetPassed`).',
      "`stale: true` means the reading is the last one Orca has and the latest refresh failed; check `updatedAt` and `error`. Stale windows refresh within Orca's throttles before the reply.",
      '`--environment` / `--pairing-code` are rejected rather than ignored; run it on the host whose usage you want to see.'
    ],
    examples: ['orca usage', 'orca usage --json']
  }
]
