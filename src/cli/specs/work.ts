import type { CommandSpec } from '../discovery/command-spec'
import { CLI_GLOBAL_FLAGS } from '../../shared/cli/cli-argument-boundary'

export const WORK_COMMAND_SPECS: CommandSpec[] = [
  {
    path: ['work', 'status'],
    summary: 'Show this host’s heavy command queue',
    usage: 'orca work status [--json]',
    allowedFlags: [...CLI_GLOBAL_FLAGS]
  },
  {
    path: ['work', 'run'],
    summary: 'Queue a custom heavy command on this computer',
    usage: 'orca work run -- <command> [arguments]',
    allowedFlags: [],
    argumentMode: 'passthrough',
    notes: [
      'Runs on this computer, including outside a Git workspace. Orca must be running here. Host settings show queued commands and offer an explicit bypass.'
    ]
  },
  {
    path: ['work', 'wrap'],
    hidden: true,
    summary: 'Classify a managed command and queue it when heavy',
    usage: 'orca work wrap -- <command> [arguments]',
    allowedFlags: [],
    argumentMode: 'passthrough'
  }
]
