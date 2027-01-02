import { assertFileMutationOwnershipCapability } from '#shared/file-write/file-mutation-ownership'
import {
  isRecoverableRemoteRuntimeConnectionError,
  toRemoteRuntimeClientErrorLike
} from '#shared/remote-runtime/remote-runtime-client-error-classification'
import {
  runtimeHostContactRegainedSince,
  subscribeRuntimeHostContactRegained,
  type RuntimeHostContact
} from '../../hosts/connections/runtime-host-contact-regained'
import { callRuntimeRpc } from '../../rpc/calls/runtime-rpc-call'
import { RuntimeRpcCallError } from '../../rpc/calls/runtime-rpc-result'
import { isIdleStopRefusal } from '@/runtime/rpc/compatibility/runtime-compatibility-probe'
import { getRuntimeEnvironmentRevision } from '../../rpc/environment-revisions/runtime-environment-revision'
import { isRuntimeConnectionChangedError } from './runtime-file-mutation-rpc'

type TempFileHost = {
  target: { kind: 'environment'; environmentId: string }
  expectedEnvironmentPairingRevision: number | undefined
}

/** Runs `remove` for a transfer's temp file; a host it did not reach is asked once it is back.
 *  A refusal is final: `reportRefusal` throws it, or this window's own refusal to ask, for a caller
 *  with no other failure to show. */
export async function removeRuntimeTempFile(
  host: TempFileHost,
  params: { worktree: string; relativePath: string; recursive: boolean },
  contactAtStart: RuntimeHostContact,
  remove: () => Promise<unknown>,
  reportRefusal = false
): Promise<void> {
  try {
    await remove()
  } catch (error) {
    const { environmentId } = host.target
    // A re-paired or removed host never takes this request again, so there is nothing to wait for.
    const pairingHeld = (): boolean =>
      getRuntimeEnvironmentRevision(environmentId) === host.expectedEnvironmentPairingRevision
    // Nothing else is an answer: with the host lost, this window itself refuses to send.
    if (!pairingHeld() || (error instanceof RuntimeRpcCallError && !hostNotReached(error))) {
      if (reportRefusal) {
        throw error
      }
      return
    }
    const removeLate = async (): Promise<void> => {
      try {
        if (pairingHeld()) {
          await deleteFromAnsweringHost(host, params)
        }
      } catch (lateError) {
        if (hostNotReached(lateError)) {
          return
        }
      }
      stopWaiting()
    }
    const stopWaiting = subscribeRuntimeHostContactRegained(environmentId, () => void removeLate())
    if (runtimeHostContactRegainedSince(contactAtStart, environmentId)) {
      void removeLate()
    } else if (reportRefusal && !hostNotReached(error)) {
      throw error
    }
  }
}

function hostNotReached(error: unknown): boolean {
  return (
    isRuntimeConnectionChangedError(error) ||
    isIdleStopRefusal(error) ||
    isRecoverableRemoteRuntimeConnectionError(toRemoteRuntimeClientErrorLike(error))
  )
}

/** Held to the pairing, not the runtime: a restarted server still has the file. */
async function deleteFromAnsweringHost(host: TempFileHost, params: unknown): Promise<void> {
  const options = {
    timeoutMs: 15_000,
    expectedEnvironmentPairingRevision: host.expectedEnvironmentPairingRevision,
    // Nobody asked for this cleanup: it must never wake a host Orca stopped idle.
    background: true
  }
  const status = await callRuntimeRpc(host.target, 'status.get', undefined, options)
  assertFileMutationOwnershipCapability(status)
  await callRuntimeRpc(host.target, 'files.delete', params, {
    ...options,
    expectedEnvironmentRuntimeId: status.runtimeId
  })
}
