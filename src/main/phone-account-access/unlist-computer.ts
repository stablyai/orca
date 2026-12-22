import * as z from 'zod'
import { getAppEnvironment } from '../../shared/app-lifecycle/app-environment'
import { THIS_COMPUTER_PATH } from '../../shared/connector-computer-contract'
import { ORCA_CLOUD_PHONE_SIGN_IN_FLAG } from '../../shared/orca-profiles/orca-cloud-capabilities'
import { requestConnector } from '../connector-cloud/connector-cloud-request'
import { resolveConnectorOrigin } from '../connector-cloud/connector-origin'
import { mainSessionFetch } from '../network/main-session-fetch'
import type { OrcaCloudSession } from '../orca-profiles/cloud-session/profile-cloud-session-store'
import { loadOrCreateHostInstallationId } from '../runtime/hosts/platform-probe/host-descriptor'

// Signing out waits for this, so not long.
const TIMEOUT_MS = 3_000

/** Takes this computer off the list on the account's phones, as a sign-in that is about to end: its
 *  token counts no more after. Never fails; unreached, the computer stays listed as off. */
export async function unlistComputer(
  userDataPath: string,
  session: OrcaCloudSession,
  fetchImpl: typeof globalThis.fetch = mainSessionFetch
): Promise<void> {
  if (session.capabilities?.flags?.[ORCA_CLOUD_PHONE_SIGN_IN_FLAG] !== true) {
    return
  }
  const machineId = await loadOrCreateHostInstallationId(userDataPath).catch(() => null)
  if (machineId) {
    const origin = resolveConnectorOrigin(process.env, getAppEnvironment().isPackaged())
    await requestConnector(
      {
        method: 'DELETE',
        url: `${origin}${THIS_COMPUTER_PATH}`,
        token: session.accessToken,
        headers: { 'x-orca-machine-id': machineId },
        fetchImpl,
        timeoutMs: TIMEOUT_MS
      },
      z.undefined()
    )
  }
}
