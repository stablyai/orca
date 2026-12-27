import {
  parseUncHostNotAllowedError,
  UncHostAccessCancelledError
} from '../../../../../shared/file-access/local-file-access'
import {
  normalizeUncHostKey,
  type UncHostConfirmDecision
} from '../../../../../shared/file-access/unc-host'

const inFlightConfirmations = new Map<string, Promise<UncHostConfirmDecision>>()
const cancelledBackgroundUncHosts = new Set<string>()

function hostApprovalKey(rawHost: string): string {
  return normalizeUncHostKey(rawHost) || rawHost.toLowerCase()
}

function confirmUncHostSingleFlight(
  rawHost: string,
  confirm: (host: string) => Promise<UncHostConfirmDecision>
): Promise<UncHostConfirmDecision> {
  const key = hostApprovalKey(rawHost)
  const existing = inFlightConfirmations.get(key)
  if (existing) {
    return existing
  }
  const request = confirm(rawHost).finally(() => {
    inFlightConfirmations.delete(key)
  })
  inFlightConfirmations.set(key, request)
  return request
}

/**
 * Run a user-initiated or restored-tab local file operation; if main refuses an unapproved
 * external Windows UNC host, prompt once per host and retry when approved.
 * When `stickyCancel` is true (background/restored reads), cancelling remembers the refusal
 * for this session so retries and conflict scans do not re-prompt until an explicit user open approves it.
 */
export async function withUncHostConfirmation<T>(
  operation: () => Promise<T>,
  options: { stickyCancel?: boolean } = {}
): Promise<T> {
  try {
    return await operation()
  } catch (error) {
    const uncHost = parseUncHostNotAllowedError(error)
    const confirm =
      typeof window !== 'undefined' ? window.api?.shell?.confirmUncHostAccess : undefined
    if (!uncHost || !confirm) {
      throw error
    }
    const key = hostApprovalKey(uncHost)
    if (options.stickyCancel && cancelledBackgroundUncHosts.has(key)) {
      throw new UncHostAccessCancelledError(uncHost)
    }
    const decision = await confirmUncHostSingleFlight(uncHost, confirm)
    if (decision === 'cancel') {
      cancelledBackgroundUncHosts.add(key)
      throw new UncHostAccessCancelledError(uncHost)
    }
    cancelledBackgroundUncHosts.delete(key)
    return operation()
  }
}

export function clearCancelledUncHostsForTest(): void {
  cancelledBackgroundUncHosts.clear()
}
