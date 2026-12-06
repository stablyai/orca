import {
  parseUncHostNotAllowedError,
  UncHostAccessCancelledError
} from '../../../../../shared/file-access/local-file-access'
import {
  normalizeUncHostKey,
  type UncHostConfirmDecision
} from '../../../../../shared/file-access/unc-host'

const inFlightConfirmations = new Map<string, Promise<UncHostConfirmDecision>>()

function confirmUncHostSingleFlight(
  rawHost: string,
  confirm: (host: string) => Promise<UncHostConfirmDecision>
): Promise<UncHostConfirmDecision> {
  const key = normalizeUncHostKey(rawHost) || rawHost.toLowerCase()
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
 */
export async function withUncHostConfirmation<T>(operation: () => Promise<T>): Promise<T> {
  try {
    return await operation()
  } catch (error) {
    const uncHost = parseUncHostNotAllowedError(error)
    const confirm =
      typeof window !== 'undefined' ? window.api?.shell?.confirmUncHostAccess : undefined
    if (!uncHost || !confirm) {
      throw error
    }
    const decision = await confirmUncHostSingleFlight(uncHost, confirm)
    if (decision === 'cancel') {
      throw new UncHostAccessCancelledError(uncHost)
    }
    return operation()
  }
}
