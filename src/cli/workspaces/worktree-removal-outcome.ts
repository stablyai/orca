import type { RuntimeWorktreeRemoveResult } from '#shared/worktree/catalog/runtime-worktree-contracts'
import type { RuntimeRpcSuccess } from '#shared/remote-runtime/rpc/runtime-rpc-envelope'
import { keptCheckoutCertainty } from '#shared/worktree/create-types'
import { printResult } from '../output/command-result-output'
import type { RemovalIgnoredFiles } from './worktree-removal-hidden-edits'

const EMPTY_IGNORED_FILES: RemovalIgnoredFiles = {
  names: [],
  found: 0,
  total: 0,
  sampled: 0,
  complete: true
}

/** A kept workspace exits 1 so `worktree rm && next` does not run next. */
export function printWorktreeRemovalOutcome(
  response: RuntimeRpcSuccess<RuntimeWorktreeRemoveResult>,
  json: boolean,
  ignoredFiles: RemovalIgnoredFiles = EMPTY_IGNORED_FILES
): void {
  const kept = keptCheckoutCertainty(response.result)
  // The checkout survives on kept paths; naming must not claim those files are gone.
  const willRemove = kept === 'none' && willRemoveCheckout(response.result)
  const names = willRemove ? [...ignoredFiles.names] : []
  const confirmed = willRemove && response.result.removed === true
  // One partial condition feeds both the text " and more" and the JSON marker.
  const partial =
    willRemove &&
    (!ignoredFiles.complete ||
      ignoredFiles.total > ignoredFiles.sampled ||
      ignoredFiles.found > ignoredFiles.names.length)
  if (json) {
    const outcome: RuntimeRpcSuccess<
      RuntimeWorktreeRemoveResult & {
        ignoredFilesRemoved?: string[]
        ignoredFilesRemovalPending?: string[]
        ignoredFilesRemovalComplete?: boolean
      }
    > = {
      ...response,
      ...(names.length > 0 || partial
        ? {
            result: {
              ...response.result,
              ...(names.length > 0
                ? { [confirmed ? 'ignoredFilesRemoved' : 'ignoredFilesRemovalPending']: names }
                : {}),
              ...(partial ? { ignoredFilesRemovalComplete: false } : {})
            }
          }
        : {})
    }
    printResult(outcome, json, (value) => formatOutcome(value, kept))
  } else {
    if (names.length > 0) {
      console.error(
        `warning: ${confirmed ? 'removed' : 'removal will delete'} ignored files only this worktree had: ${names.join(', ')}${partial ? ' and more' : ''}`
      )
    } else if (partial) {
      console.error(
        'warning: the ignored-file check was cut short, so unlisted ignored files may have been removed too'
      )
    }
    printResult(response, json, (value) => formatOutcome(value, kept))
  }
  if (kept !== 'none') {
    process.exitCode = 1
  }
}

function willRemoveCheckout(value: RuntimeWorktreeRemoveResult): boolean {
  return value.removed === true || value.removing === true || value.stopsCaller === true
}

function formatOutcome(
  value: RuntimeWorktreeRemoveResult,
  kept: ReturnType<typeof keptCheckoutCertainty>
): string {
  if (kept === 'unconfirmed') {
    return "removed: false\nCouldn't check with Git, so Orca kept the workspace."
  }
  if (kept === 'listed') {
    return 'removed: false\nGit lists a checkout at this path, so Orca kept the workspace.'
  }
  if (value.stopsCaller) {
    return formatCallerStopAccepted('then removes the workspace.')
  }
  // Hosts that predate waiting answer on acceptance.
  if (value.removing) {
    return 'removed: false\nOrca is still deleting the checkout in the background.'
  }
  return value.removed === true ? 'removed: true' : 'Removal is not confirmed.'
}

/** The host answered before stopping the terminal or agent session that ran this command. */
export function formatCallerStopAccepted(then: string): string {
  return `removing: true\nOrca accepted the removal. It now stops this workspace's terminals and agent sessions, including the one running this command, and ${then} If a later step fails, Orca logs why and the removal can be partial.`
}
