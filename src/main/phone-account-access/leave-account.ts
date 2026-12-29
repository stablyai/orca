import * as z from 'zod'
import { getAppEnvironment } from '../../shared/app-lifecycle/app-environment'
import { THIS_COMPUTER_PATH } from '../../shared/connector-computer-contract'
import { ORCA_CLOUD_PHONE_SIGN_IN_FLAG } from '../../shared/orca-profiles/orca-cloud-capabilities'
import { requestConnector } from '../connector-cloud/connector-cloud-request'
import { resolveConnectorOrigin } from '../connector-cloud/connector-origin'
import { mainSessionFetch } from '../network/main-session-fetch'
import type { OrcaCloudAuthConfig } from '../orca-profiles/cloud-auth/profile-cloud-auth-config'
import type { OrcaCloudSession } from '../orca-profiles/cloud-session/profile-cloud-session-store'
import { loadOrCreateHostInstallationId } from '../runtime/hosts/platform-probe/host-descriptor'
import { AccountPhonesStore } from './account-phones-store'

// Signing out waits for this, so not long.
const TIMEOUT_MS = 3_000

// A new login must not publish this computer before an old DELETE for the same row settles.
const departures = new Map<string, Promise<void>>()

export function pendingComputerDeparture(
  userDataPath: string,
  userId: string
): Promise<void> | undefined {
  return departures.get(JSON.stringify([userDataPath, userId]))
}

export const phoneSignOutUrl = (origin: string, sessionId: string): string =>
  `${origin}/v1/desktop/auth/sessions/${encodeURIComponent(sessionId)}/revoke`

/** What this computer still owes an account, asked as the sign-in that is about to end, since its token
 *  counts no more after: it leaves the list on the account's phones, and phones removed here are signed
 *  out. Never fails. Unreached, the computer stays listed as off and those phones stay signed in, until
 *  the account signs in here again. */
export async function leaveAccount(
  userDataPath: string,
  { apiBaseUrl }: Pick<OrcaCloudAuthConfig, 'apiBaseUrl'>,
  account: { userId: string } | undefined,
  session: OrcaCloudSession,
  fetchImpl: typeof globalThis.fetch = mainSessionFetch
): Promise<void> {
  if (session.capabilities?.flags?.[ORCA_CLOUD_PHONE_SIGN_IN_FLAG] !== true) {
    return
  }
  const asked = { token: session.accessToken, fetchImpl, timeoutMs: TIMEOUT_MS }
  const departure = loadOrCreateHostInstallationId(userDataPath)
    .then(async (machineId) => {
      await requestConnector(
        {
          ...asked,
          method: 'DELETE',
          url: `${resolveConnectorOrigin(process.env, getAppEnvironment().isPackaged())}${THIS_COMPUTER_PATH}`,
          headers: { 'x-orca-machine-id': machineId }
        },
        z.undefined()
      )
    })
    .catch(() => undefined)
  const userId = session.identity?.userId ?? account?.userId
  if (userId) {
    const key = JSON.stringify([userDataPath, userId])
    const settled = Promise.all([departures.get(key), departure]).then(() => {})
    departures.set(key, settled)
    void settled.then(() => {
      if (departures.get(key) === settled) {
        departures.delete(key)
      }
    })
  }
  const phones = new AccountPhonesStore(userDataPath)
  await phones.load()
  const waiting = account ? phones.toSignOut(account.userId) : []
  await Promise.all([
    departure,
    ...waiting.map((sessionId) =>
      requestConnector(
        { ...asked, method: 'POST', url: phoneSignOutUrl(apiBaseUrl, sessionId) },
        z.unknown()
      )
    )
  ])
}
