import { getOptionalJsonFlag, getOptionalStringFlag } from '../../arguments/flags'
import { resolveCallerFilePath } from '../../arguments/caller-file-path'
import { toWslCallerPath } from '../../hosts/wsl-caller-distro'
import { RuntimeClientError } from '../../runtime/connection/types'

export function getOptionalStructuredMessagePayload(
  flags: Map<string, string | boolean>,
  cwd: string
): string | undefined {
  const rawPayload = getOptionalJsonFlag(flags, 'payload')
  const taskId = getOptionalStringFlag(flags, 'task-id')
  const dispatchId = getOptionalStringFlag(flags, 'dispatch-id')
  const outcome = getOptionalStringFlag(flags, 'outcome')
  const filesModified = getOptionalStringFlag(flags, 'files-modified')
  const reportPath = getOptionalStringFlag(flags, 'report-path')
  const phase = getOptionalStringFlag(flags, 'phase')
  const hasStructuredPayload =
    taskId !== undefined ||
    dispatchId !== undefined ||
    outcome !== undefined ||
    filesModified !== undefined ||
    reportPath !== undefined ||
    phase !== undefined
  if (!hasStructuredPayload) {
    return rawPayload
  }
  if (rawPayload !== undefined) {
    throw new RuntimeClientError(
      'invalid_argument',
      'Use either --payload or structured payload flags, not both.'
    )
  }
  // Structured flags avoid fragile PowerShell JSON quoting.
  const payload: Record<string, string | string[]> = {}
  if (taskId) {
    payload.taskId = taskId
  }
  if (dispatchId) {
    payload.dispatchId = dispatchId
  }
  if (outcome) {
    if (outcome !== 'succeeded' && outcome !== 'failed') {
      throw new RuntimeClientError(
        'invalid_argument',
        'Invalid --outcome. Expected succeeded or failed.'
      )
    }
    payload.outcome = outcome
  }
  if (filesModified) {
    payload.filesModified = filesModified
      .split(',')
      .map((file) => file.trim())
      .filter(Boolean)
  }
  if (reportPath) {
    // The reader works in another folder, where a relative path names another file. In WSL it stays a Linux path.
    payload.reportPath = toWslCallerPath(resolveCallerFilePath(reportPath, cwd))
  }
  if (phase) {
    payload.phase = phase
  }
  return JSON.stringify(payload)
}
