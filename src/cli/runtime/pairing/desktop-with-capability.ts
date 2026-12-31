import type { RpcResultByMethod } from '#shared/rpc-contract/rpc-result-by-method'
import { readMetadata } from '../profile/metadata'
import { sendRequest } from '../connection/transport'

const DESKTOP_STATUS_TIMEOUT_MS = 10_000

/** The Orca running on this computer, if it advertises the capability; null when none does. */
export async function desktopWithCapability(
  userDataPath: string,
  capability: string,
  timeoutMs = DESKTOP_STATUS_TIMEOUT_MS
): Promise<ReturnType<typeof readMetadata> | null> {
  try {
    const metadata = readMetadata(userDataPath)
    const status = await sendRequest<RpcResultByMethod['status.get']>(
      metadata,
      'status.get',
      undefined,
      Math.min(timeoutMs, DESKTOP_STATUS_TIMEOUT_MS)
    )
    return status.ok && status.result.capabilities?.includes(capability) ? metadata : null
  } catch {
    return null
  }
}
