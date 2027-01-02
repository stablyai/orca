import { isAntigravitySuspendedText } from '../acp/acp-dialects/antigravity-executor-error'
import { AGY_HOST_SELECTION } from '../antigravity/accounts/agy-account-selection'
import { track } from './client'

function savedAccountsBucket(hostStore: boolean): '0' | '1' | '2+' | 'unknown' {
  if (!hostStore) {
    return 'unknown'
  }
  const count = AGY_HOST_SELECTION.savedAccountCount()
  if (count === undefined) {
    return 'unknown'
  }
  return count === 0 ? '0' : count === 1 ? '1' : '2+'
}

/** Counts a live failed Antigravity turn whose text indicates a Terms of Service suspension. */
export function observeAntigravitySuspendedFailure(
  text: string | undefined,
  hostStore: boolean
): void {
  if (!isAntigravitySuspendedText(text)) {
    return
  }
  try {
    track('antigravity_access_suspended', { saved_accounts: savedAccountsBucket(hostStore) })
  } catch {
    // Telemetry must never break failure handling.
  }
}
