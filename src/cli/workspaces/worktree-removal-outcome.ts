import type { RuntimeWorktreeRemoveResult } from '../../shared/worktree/catalog/runtime-worktree-contracts'
import type { RuntimeRpcSuccess } from '../../shared/remote-runtime/rpc/runtime-rpc-envelope'
import { keptCheckoutCertainty } from '../../shared/worktree/create-types'
import { printResult } from '../output/command-result-output'

/** A kept workspace exits 1 so `worktree rm && next` does not run next. */
export function printWorktreeRemovalOutcome(
  response: RuntimeRpcSuccess<RuntimeWorktreeRemoveResult>,
  json: boolean
): void {
  const kept = keptCheckoutCertainty(response.result)
  printResult(response, json, (value) => formatOutcome(value, kept))
  if (kept !== 'none') {
    process.exitCode = 1
  }
}

function formatOutcome(
  value: RuntimeWorktreeRemoveResult,
  kept: ReturnType<typeof keptCheckoutCertainty>
): string {
  if (kept === 'unconfirmed') {
    return "removed: false\nCouldn't check with Git, so Quibo kept the workspace."
  }
  if (kept === 'listed') {
    return 'removed: false\nGit lists a checkout at this path, so Quibo kept the workspace.'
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
  return `removing: true\nOrca accepted the removal. It now stops this workspace's terminals and agent sessions, including the one running this command, and ${then} If a later step fails, Quibo logs why and the removal can be partial.`
}
