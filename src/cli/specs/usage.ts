import { LOCAL_COMMAND_FLAGS } from '../arguments/args'
import type { CommandSpec } from '../discovery/command-spec'

export const USAGE_COMMAND_SPECS: CommandSpec[] = [
  {
    path: ['usage'],
    summary: 'Show agent provider usage and pace on this Orca host',
    usage: 'orca usage [--json]',
    allowedFlags: [...LOCAL_COMMAND_FLAGS],
    notes: [
      'Lists each rate-limit window with its used percent, reset time, and pace: how far usage runs ahead of (deficit) or behind (reserve) an even burn through the window, and whether it lasts until reset.',
      'Pace is null until 3% of a window has elapsed, and when the provider reports no reset time.',
      'Providers that are not set up are left out; one whose refresh failed shows its error.',
      '`--environment` / `--pairing-code` are rejected rather than ignored; run it on the host whose usage you want to see.'
    ],
    examples: ['orca usage', "orca usage --json | jq '.result.providers[].windows[].pace'"]
  }
]
