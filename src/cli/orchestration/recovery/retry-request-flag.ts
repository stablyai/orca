import { rejectValuelessFlag } from '../../arguments/flags'
import { RuntimeClientError } from '../../runtime/connection/types'
import {
  isOrchestrationRetryRequestId,
  REQUEST_ID_GUIDANCE,
  RETRY_REQUEST_ID_GUIDANCE
} from '../../../shared/orchestration/orchestration-retry-request-id'

function readUuidRequestFlag(
  flags: Map<string, string | boolean>,
  flagName: string,
  guidance: string
): string | undefined {
  const value = flags.get(flagName)
  rejectValuelessFlag(value, flagName)
  if (value === undefined) {
    return undefined
  }
  if (!isOrchestrationRetryRequestId(value)) {
    throw new RuntimeClientError('invalid_argument', guidance)
  }
  return value
}

/** Reject damaged identities: falling back to a fresh id could replay an already-applied mutation. */
export function readRetryRequestFlag(flags: Map<string, string | boolean>): string | undefined {
  return readUuidRequestFlag(flags, 'retry-request', RETRY_REQUEST_ID_GUIDANCE)
}

/** Accept a caller-supplied pre-registered UUID before any side effect runs. */
export function readRequestIdFlag(flags: Map<string, string | boolean>): string | undefined {
  return readUuidRequestFlag(flags, 'request-id', REQUEST_ID_GUIDANCE)
}
