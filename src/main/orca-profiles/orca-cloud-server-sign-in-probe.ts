import { mainSessionFetch } from '../network/main-session-fetch'
import { HostCopyError } from '../../shared/host-copy/host-copy-error'
import { cloudSignInFailure } from './cloud-auth/profile-cloud-request-error'
import type { OrcaCloudAuthConfig } from './cloud-auth/profile-cloud-auth-config'

const PROBE_TIMEOUT_MS = 10_000

/** Whether Orca Cloud accepts server sign-ins; checked before any browser opens because a
 * browser-side `unauthorized_client` never reaches the host. */
export type OrcaServerSignInProbe = (
  config: Pick<OrcaCloudAuthConfig, 'apiBaseUrl'>,
  clientId: string
) => Promise<boolean>

export async function probeOrcaServerSignIn(
  config: Pick<OrcaCloudAuthConfig, 'apiBaseUrl'>,
  clientId: string
): Promise<boolean> {
  const url = new URL(
    `/v1/desktop/auth/clients/${encodeURIComponent(clientId)}`,
    `${config.apiBaseUrl}/`
  )
  let response: Response
  try {
    response = await mainSessionFetch(url, { signal: AbortSignal.timeout(PROBE_TIMEOUT_MS) })
  } catch (error) {
    const failure = cloudSignInFailure(error)
    if (failure.errorCode) {
      throw new HostCopyError(failure.errorCode, failure.errorParams)
    }
    throw new Error("Couldn't reach Orca Cloud. Check this server's network and try again.")
  }
  await response.body?.cancel().catch(() => {})
  if (response.status === 200) {
    return true
  }
  if (response.status === 404) {
    return false
  }
  throw new Error(`Orca Cloud answered ${response.status}. Try again in a moment.`)
}
