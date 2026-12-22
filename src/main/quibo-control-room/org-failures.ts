import { QuiboRepeatedFailuresSchema } from '../../shared/quibo/control-room-schemas'
import type { QuiboFailureReport } from '../../shared/quibo/control-room-types'
import { friendlyEngineError, resolveOrg } from './control-room-service'
import { EngineClientError, engineRpc } from './engine-http-client'
import { readOrgEngineToken } from './org-registry'

const WINDOW_MS = 7 * 24 * 60 * 60_000

/** Tickets of the organisation whose runs failed more than once in the last 7 days. */
export async function getQuiboRepeatedFailures(
  orgName: string,
  userDataPath?: string
): Promise<QuiboFailureReport> {
  const org = await resolveOrg(orgName, userDataPath)
  if (!org) {
    return { status: 'unavailable', error: 'Organisation not found on this computer.' }
  }
  const token = await readOrgEngineToken(org.engineTokenFile)
  if (!token) {
    return { status: 'unavailable', error: 'This organisation engine is not connected yet.' }
  }
  try {
    const failures = await engineRpc(
      org.engineUrl,
      token,
      'tickets.repeatedFailures',
      QuiboRepeatedFailuresSchema,
      [{ from: new Date(Date.now() - WINDOW_MS).toISOString() }]
    )
    return { status: 'ready', failures }
  } catch (error) {
    // No ticket is asked for by id, so only the call itself can be missing.
    return error instanceof EngineClientError && error.code === 'not-found'
      ? { status: 'needs-update', part: 'engine' }
      : { status: 'unavailable', error: friendlyEngineError(error) }
  }
}
