import type { CommandSpec } from '../discovery/command-spec'
import { CLI_GLOBAL_FLAGS as GLOBAL_FLAGS } from '../../shared/cli/cli-argument-boundary'

export const BROWSER_EXTENSION_SPECS: readonly CommandSpec[] = [
  {
    path: ['browser', 'extension', 'list'],
    retiredPaths: [['extension', 'list']],
    summary: 'List installed browser extensions and their enabled state',
    usage: 'orca browser extension list [--profile <id>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'profile'],
    notes: ['Desktop only. Defaults to the default browser profile on this Orca host.']
  },
  {
    path: ['browser', 'extension', 'reload'],
    retiredPaths: [['extension', 'reload']],
    summary: 'Reload an installed unpacked browser extension',
    usage:
      'orca browser extension reload <extension-id> [--json] | orca browser extension reload --path <folder> [--json]',
    positionalArgs: ['extension-id'],
    allowedFlags: [...GLOBAL_FLAGS, 'extension-id', 'path'],
    notes: [
      'Desktop only. --path selects an already installed unpacked source folder; it never installs one.',
      'Like the Settings reload button, this restarts the extension in every profile where it is enabled.'
    ]
  }
]
