import { getOptionalJsonFlag, getOptionalStringFlag } from '../../arguments/flags'
import { RuntimeClientError } from '../../runtime/connection/types'

import { reviewFilesDigest } from './review-files'

export async function getOptionalStructuredMessagePayload(
  flags: Map<string, string | boolean>,
  cwd: string
): Promise<string | undefined> {
  const rawPayload = getOptionalJsonFlag(flags, 'payload')
  const taskId = getOptionalStringFlag(flags, 'task-id')
  const dispatchId = getOptionalStringFlag(flags, 'dispatch-id')
  const outcome = getOptionalStringFlag(flags, 'outcome')
  const filesModified = getOptionalStringFlag(flags, 'files-modified')
  const reportPath = getOptionalStringFlag(flags, 'report-path')
  const phase = getOptionalStringFlag(flags, 'phase')
  const reviewFiles = getOptionalStringFlag(flags, 'review-files')
  if (
    reviewFiles !== undefined &&
    (flags.get('type') !== 'worker_done' ||
      !phase ||
      !['review-pass', 'review-revise', 'reviewed'].includes(phase))
  ) {
    throw new RuntimeClientError(
      'invalid_argument',
      'Use --review-files with --type worker_done and --phase review-pass, review-revise or reviewed.'
    )
  }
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
    payload.reportPath = reportPath
  }
  if (phase) {
    payload.phase =
      reviewFiles === undefined ? phase : `${phase}:${await reviewFilesDigest(cwd, reviewFiles)}`
  }
  return JSON.stringify(payload)
}
