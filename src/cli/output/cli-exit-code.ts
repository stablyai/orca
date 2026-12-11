import { cliErrorCode } from './cli-error'
import {
  WORKER_CAPACITY_EXCEEDED_CODE,
  WORKER_CAPACITY_EXCEEDED_EXIT_CODE
} from '../../shared/orchestration/workers/worker-capacity'

const PLUGIN_EXIT_CODES: Readonly<Record<string, number>> = {
  plugin_invalid: 2,
  approval_required: 3,
  approval_stale: 3
}

const ORCHESTRATION_EXIT_CODES: Readonly<Record<string, number>> = {
  [WORKER_CAPACITY_EXCEEDED_CODE]: WORKER_CAPACITY_EXCEEDED_EXIT_CODE
}

/** `orca plugin` exit codes are a stable contract so scripts can tell "invalid" and "ask a human" apart from failure;
 *  `orca orchestration` keeps one for "this host has no free place for a worker", which a script waits out. */
export function cliErrorExitCode(error: unknown, commandPath: readonly string[]): number {
  const code = cliErrorCode(error)
  const codes =
    commandPath[0] === 'plugin'
      ? PLUGIN_EXIT_CODES
      : commandPath[0] === 'orchestration'
        ? ORCHESTRATION_EXIT_CODES
        : undefined
  return codes && code ? (codes[code] ?? 1) : 1
}
