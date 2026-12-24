import {
  aiVaultScanIssueText,
  type AiVaultScanIssueText
} from '../../../shared/ai-vault/scanning/ai-vault-scan-issue-copy'
import { errorMessage } from '../../../shared/errors/error-message'

type WslTranscriptFsFailureCode = 'timeout' | 'capacity' | 'unavailable'

export class WslTranscriptFsError extends Error {
  constructor(
    readonly code: WslTranscriptFsFailureCode,
    message: string,
    /** Coded copy for scan-issue rows; absent for ad-hoc messages. */
    readonly text?: AiVaultScanIssueText
  ) {
    super(message)
    this.name = 'WslTranscriptFsError'
  }
}

function codedError(
  code: WslTranscriptFsFailureCode,
  text: AiVaultScanIssueText
): WslTranscriptFsError {
  return new WslTranscriptFsError(code, text.message, text)
}

export function wslTranscriptFsTimeoutError(): WslTranscriptFsError {
  return codedError('timeout', aiVaultScanIssueText('wslTranscriptFsSlow'))
}

export function wslTranscriptFsCapacityError(): WslTranscriptFsError {
  return codedError('capacity', aiVaultScanIssueText('wslTranscriptFsCapacity'))
}

export function wslTranscriptFsUnavailableError(): WslTranscriptFsError {
  return codedError('unavailable', aiVaultScanIssueText('wslTranscriptFsSlow'))
}

/** Helper-process transport fault: nothing was consulted about the mount. */
export function wslTranscriptFsProcessFailureError(detail: unknown): WslTranscriptFsError {
  const text = errorMessage(detail)
  return codedError(
    'unavailable',
    aiVaultScanIssueText('wslTranscriptFsProcessFailed', { detail: text })
  )
}

/** Reading would boot the distro (E9), or WSL couldn't say it runs; nothing touched its files. */
export function wslTranscriptFsDistroNotRunningError(
  distro: string,
  state: 'stopped' | 'unverifiable'
): WslTranscriptFsError {
  return codedError(
    'unavailable',
    aiVaultScanIssueText(state === 'stopped' ? 'wslDistroNotRunning' : 'wslDistroUnverifiable', {
      params: { distro }
    })
  )
}

export function wslTranscriptFsRefusal(error: unknown): WslTranscriptFsError {
  if (error instanceof WslTranscriptFsError) {
    return error
  }
  throw error
}
