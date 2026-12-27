import { RuntimeRpcCallError } from '../../rpc/calls/runtime-rpc-result'
import {
  isRenewableGrantError,
  renewRestoredHostFileGrant,
  type TerminalArtifactGrantTarget
} from '../grants/runtime-terminal-artifact-grant'
import { statRemoteRuntimeFile, type RuntimeRemoteFileAddress } from './runtime-file-range-client'
import { errorMessage } from '../../../../../shared/errors/error-message'

/** The host refused to renew the grant; its words say why (moved file, older host). */
export class HostFileGrantRenewalError extends Error {
  constructor(cause: unknown) {
    super(errorMessage(cause), { cause })
  }
}

// A tab keeps the grant its read used; once renewed, later clicks use the renewal instead of renewing again.
const renewedGrantIds = new Map<string, string>()

/** The tab keeps the grant its read used, which the host expires; a lapsed one is renewed, never reported. */
export async function liveGrantId(
  remote: RuntimeRemoteFileAddress & { grantId: string },
  grant: TerminalArtifactGrantTarget
): Promise<string> {
  const original = remote.grantId
  const renewalKey = grant.requireAuthorizedRoot ? `root:${original}` : original
  const current = renewedGrantIds.get(renewalKey) ?? original
  try {
    await statRemoteRuntimeFile({ ...remote, grantId: current })
    return current
  } catch (error) {
    // Why: hosts that stream granted chunks but predate their stat can't say; the download will.
    if (error instanceof RuntimeRpcCallError && error.code === 'method_not_found') {
      return current
    }
    if (!isRenewableGrantError(error)) {
      throw error
    }
  }
  try {
    const renewed = await renewRestoredHostFileGrant({
      ...grant,
      expectedEnvironmentPairingRevision: remote.expectedEnvironmentPairingRevision
    })
    renewedGrantIds.set(renewalKey, renewed)
    return renewed
  } catch (error) {
    throw new HostFileGrantRenewalError(error)
  }
}
