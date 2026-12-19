import type { CommandSpec } from '../discovery/command-spec'
import { CLI_GLOBAL_FLAGS as GLOBAL_FLAGS } from '../../shared/cli/cli-argument-boundary'

export const BROWSER_COOKIE_IMPORT_SPECS: readonly CommandSpec[] = [
  {
    path: ['cookie', 'sources'],
    summary: 'List installed browsers and profiles available for cookie import',
    usage: 'orca cookie sources [--json]',
    allowedFlags: [...GLOBAL_FLAGS]
  },
  {
    path: ['cookie', 'import'],
    summary: 'Import site cookies from another browser into a Quibo profile',
    usage:
      'orca cookie import --from <family> [--browser-profile <dir>] --domain <site> [--domain <site>...] [--page <id> | --profile <id>] [--worktree <selector>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'from', 'browser-profile', 'domain', 'profile', 'worktree'],
    repeatableFlags: ['domain'],
    notes: [
      'Agents must pass at least one --domain (up to 10 sites) and wait for the person to approve the request on the browser page.'
    ]
  },
  {
    path: ['cookie', 'refresh'],
    summary: 'Refresh previously imported site cookies from their source browser',
    usage:
      'orca cookie refresh [--page <id> | --profile <id>] [--include-changed] [--worktree <selector>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'profile', 'include-changed', 'worktree'],
    booleanFlags: ['include-changed'],
    notes: [
      'Sites changed in Quibo are kept unless --include-changed is passed. Agent requests wait for the person to approve on the browser page.'
    ]
  }
]
