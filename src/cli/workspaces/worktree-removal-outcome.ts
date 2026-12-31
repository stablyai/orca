import type { RuntimeWorktreeRemoveResult } from '#shared/worktree/catalog/runtime-worktree-contracts'
import type { RuntimeRpcSuccess } from '#shared/remote-runtime/rpc/runtime-rpc-envelope'
import type { WorktreeAtRiskLocalFiles } from '#shared/worktree/removal/at-risk-local-files'
import { keptCheckoutCertainty } from '#shared/worktree/create-types'
import { printResult } from '../output/command-result-output'

type ReportedLocalOnlyFiles = {
  count: number
  paths: string[]
  complete: boolean
}

type CliWorktreeRemoveResult = RuntimeWorktreeRemoveResult & {
  localOnlyFiles?: ReportedLocalOnlyFiles
}

export function reportedLocalOnlyFiles(
  localOnlyFiles: WorktreeAtRiskLocalFiles | null | undefined,
  result: Pick<
    RuntimeWorktreeRemoveResult,
    | 'removed'
    | 'removing'
    | 'stopsCaller'
    | 'replacementCheckoutAtPath'
    | 'replacementCheckoutUnconfirmed'
  >
): ReportedLocalOnlyFiles | null {
  if (!localOnlyFiles || localOnlyFiles.count <= 0) {
    return null
  }
  if (keptCheckoutCertainty(result) !== 'none') {
    return null
  }
  if (!(result.removed === true || result.removing || result.stopsCaller)) {
    return null
  }
  return {
    count: localOnlyFiles.count,
    paths: localOnlyFiles.paths ?? localOnlyFiles.samplePaths,
    complete: localOnlyFiles.complete
  }
}

/** A kept workspace exits 1 so `worktree rm && next` does not run next. */
export function printWorktreeRemovalOutcome(
  response: RuntimeRpcSuccess<RuntimeWorktreeRemoveResult>,
  json: boolean,
  localOnlyFiles?: WorktreeAtRiskLocalFiles | null
): void {
  const kept = keptCheckoutCertainty(response.result)
  const reported = json ? reportedLocalOnlyFiles(localOnlyFiles, response.result) : null
  const output: RuntimeRpcSuccess<CliWorktreeRemoveResult> = reported
    ? { ...response, result: { ...response.result, localOnlyFiles: reported } }
    : response
  printResult(output, json, (value) => formatOutcome(value, kept))
  if (kept !== 'none') {
    process.exitCode = 1
  }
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
