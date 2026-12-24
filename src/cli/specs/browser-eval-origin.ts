import type { CommandSpec } from '../discovery/command-spec'
import { CLI_GLOBAL_FLAGS } from '../../shared/cli/cli-argument-boundary'
import { BROWSER_EVAL_ORIGIN_PATH } from '../../shared/browser/automation/browser-eval-origin'

export const BROWSER_EVAL_ORIGIN_SPEC: CommandSpec = {
  path: [...BROWSER_EVAL_ORIGIN_PATH],
  retiredPaths: [[BROWSER_EVAL_ORIGIN_PATH[1]]],
  summary: 'Evaluate in a unique local browser tab at an exact HTTPS origin',
  usage:
    'orca browser eval-origin --expect-origin <https-origin> --expect-profile <id> --expression <js> [--json]',
  allowedFlags: [...CLI_GLOBAL_FLAGS, 'expect-origin', 'expect-profile', 'expression']
}
