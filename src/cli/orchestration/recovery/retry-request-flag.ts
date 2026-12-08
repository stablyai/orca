import { rejectValuelessFlag } from '../../arguments/flags'
import { RuntimeClientError } from '../../runtime/connection/types'
import {
  isOrchestrationRetryRequestId,
  RETRY_REQUEST_ID_GUIDANCE
} from '../../../shared/orchestration/orchestration-retry-request-id'

/** Reject damaged identities: falling back to a fresh id could replay an already-applied mutation. */
export function readRetryRequestFlag(flags: Map<string, string | boolean>): string | undefined {
  const unsentReport = flags.has('retry-unsent-report')
  if (
    unsentReport &&
    (flags.has('retry-request') || flags.get('type') !== 'worker_done' || !flags.has('report-path'))
  ) {
    throw new RuntimeClientError(
      'invalid_argument',
      '--retry-unsent-report requires worker_done with --report-path and takes the original request ID.'
    )
  }
  const flag = unsentReport ? 'retry-unsent-report' : 'retry-request'
  const value = flags.get(flag)
  rejectValuelessFlag(value, flag)
  if (value === undefined) {
    return undefined
  }
  if (!isOrchestrationRetryRequestId(value)) {
    throw new RuntimeClientError(
      'invalid_argument',
      RETRY_REQUEST_ID_GUIDANCE.replace('--retry-request', `--${flag}`)
    )
  }
  return value
}
