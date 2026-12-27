import {
  cleanupConditions,
  requireCleanupCapability,
  separateCleanupSocketRefusal
} from '../workspaces/cleanup-conditions'
import type {
  RuntimeTerminalClose,
  RuntimeWorktreeTerminalCloseResult
} from '#shared/terminal/runtime/runtime-terminal-contracts'
import type { CommandHandler } from '../dispatch/dispatch'
import { formatTerminalClose } from './terminal-format'
import { reportCliError } from '../output/cli-error'
import { explainRuntimeRefusal } from '../output/runtime-refusal-explanation'
import { printResult } from '../output/command-result-output'
import { RuntimeClientError } from '../runtime/connection/types'
import { getRequiredWorktreeSelector } from '../workspace-selection/workspace-selector'
import { getTerminalHandle } from './terminal-selector'
import { describeUnconfirmedCloseStop } from '#shared/terminal/pty/lifecycle/pty-liveness-verdict'

/** A false stop receipt is an error only when the host supplied a liveness verdict. */
function terminalCloseFailure(close: RuntimeTerminalClose): RuntimeClientError | null {
  if (close.ptyKilled || close.ptyStopVerdict === undefined) {
    return null
  }

  if (close.ptyStopVerdict === 'live') {
    return new RuntimeClientError(
      'terminal_stop_live',
      `Terminal ${close.handle} close failed to confirm the PTY stopped (live). The PTY is live.`,
      { close }
    )
  }
  return new RuntimeClientError(
    'terminal_stop_unverifiable',
    `Closed terminal ${close.handle}. ${describeUnconfirmedCloseStop(close)}`,
    { close }
  )
}

function terminalCloseAllFailure(
  close: RuntimeWorktreeTerminalCloseResult
): RuntimeClientError | null {
  if (!close.ptyStopVerdict) {
    return null
  }
  const detail =
    close.ptyStopVerdict === 'live'
      ? 'At least one PTY is live.'
      : `At least one PTY was not confirmed stopped: ${close.ptyStopReason ?? 'its owning host could not be reached'}.`
  return new RuntimeClientError(
    close.ptyStopVerdict === 'live' ? 'terminal_stop_live' : 'terminal_stop_unverifiable',
    `Workspace terminal close did not confirm every PTY stopped (${close.ptyStopVerdict}). ${detail}`,
    { close }
  )
}

export const terminalCloseHandler: CommandHandler = async ({ flags, client, cwd, json }) => {
  const preconditions = cleanupConditions(
    flags,
    flags.get('all') === true ? 'terminal.closeAll' : 'terminal.close'
  )
  if (flags.get('all') === true) {
    if (flags.has('terminal') || flags.get('tab') === true) {
      throw new RuntimeClientError(
        'invalid_argument',
        '--all uses --worktree and cannot be combined with --terminal or --tab'
      )
    }
    try {
      const params = {
        worktree: await getRequiredWorktreeSelector(flags, 'worktree', cwd, client),
        ...(preconditions ? { preconditions } : {})
      }
      const result = await client.call<RuntimeWorktreeTerminalCloseResult>(
        'terminal.closeAll',
        params,
        preconditions
          ? {
              requestSelection: {
                separateSocketRefusal: separateCleanupSocketRefusal,
                paramsForStatus(raw) {
                  requireCleanupCapability(raw)
                  return params
                }
              }
            }
          : undefined
      )
      const failure = terminalCloseAllFailure(result.result)
      if (failure) {
        reportCliError(failure, json)
        process.exitCode = 1
        return
      }
      printResult(
        result,
        json,
        (value) =>
          `Closed ${value.closed} terminal tabs and stopped ${value.stopped} terminal processes.`
      )
      return
    } catch (error) {
      if (error instanceof RuntimeClientError && error.code === 'method_not_found') {
        throw new RuntimeClientError(
          'incompatible_runtime',
          'This Orca host does not support closing every terminal in a workspace yet. Update Orca on the host and try again.'
        )
      }
      throw error
    }
  }
  if (flags.has('worktree')) {
    throw new RuntimeClientError(
      'invalid_argument',
      'Closing a workspace requires --all: terminal close --worktree <selector> --all'
    )
  }
  const method = flags.get('tab') === true ? 'terminal.closeTab' : 'terminal.close'
  const terminal = await getTerminalHandle(flags, cwd, client)
  const result = await client
    .call<{ close: RuntimeTerminalClose }>(method, { terminal })
    .catch((error: unknown) => {
      throw explainRuntimeRefusal(error, terminal)
    })
  // A successful RPC can leave a live or unverified PTY; retain the host receipt in error.data.
  const failure = terminalCloseFailure(result.result.close)
  if (failure) {
    // Keep human liveness warnings; JSON needs a failure envelope to distinguish an unconfirmed stop.
    if (json) {
      reportCliError(failure, true)
    } else {
      printResult(result, false, formatTerminalClose)
    }
    process.exitCode = 1
    return
  }
  printResult(result, json, formatTerminalClose)
}
