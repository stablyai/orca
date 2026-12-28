import type { CommandSpec } from '../discovery/command-spec'
import { CLI_GLOBAL_FLAGS as GLOBAL_FLAGS } from '../../shared/cli/cli-argument-boundary'

export const BROWSER_IDENTITY_SPECS: readonly CommandSpec[] = [
  {
    path: ['browser', 'identity', 'get'],
    summary: 'Show the browser identity configured on this Orca host',
    usage: 'orca browser identity get [--json]',
    aliases: [['browser', 'identity', 'show']],
    allowedFlags: [...GLOBAL_FLAGS]
  },
  {
    path: ['browser', 'identity', 'set'],
    summary: 'Choose the browser identity for pages this Orca host renders',
    usage: 'orca browser identity set --mode <clean|native> [--reset] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'mode', 'reset'],
    booleanFlags: ['reset'],
    notes: ["Pages a paired desktop renders for this host use that desktop's identity."]
  }
]
