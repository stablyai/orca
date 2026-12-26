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
  const phones = new AccountPhonesStore(userDataPath)
  const [machineId] = await Promise.all([
    loadOrCreateHostInstallationId(userDataPath).catch(() => null),
    phones.load()
  ])
  const asked = { token: session.accessToken, fetchImpl, timeoutMs: TIMEOUT_MS }
  const waiting = account ? phones.toSignOut(account.userId) : []
  await Promise.all([
    ...waiting.map((sessionId) =>
      requestConnector(
        { ...asked, method: 'POST', url: phoneSignOutUrl(apiBaseUrl, sessionId) },
        z.unknown()
      )
    ),
    machineId &&
      requestConnector(
        {
          ...asked,
          method: 'DELETE',
          url: `${resolveConnectorOrigin(process.env, getAppEnvironment().isPackaged())}${THIS_COMPUTER_PATH}`,
          headers: { 'x-orca-machine-id': machineId }
        },
        z.undefined()
      )
  ])
}
