import { childProcessHasExited } from '@orca/process-host/process-tree-termination'
import { sameEndpointIdentity } from '../endpoint/identity/daemon-endpoint-incarnation'
import { parseDaemonPidOwner } from '../endpoint/identity/daemon-pid-file-parse'
import { terminateLaunchedDaemonChild } from './daemon-child-termination'
import { DaemonEndpointOwnershipError } from './daemon-endpoint-adoption'
import { takeLastDaemonExit } from './daemon-exit-record'
import type { LaunchedDaemonChild } from './daemon-launched-child'
import { claimAndUnlinkDaemonPidFile } from './daemon-pid-cleanup'

export async function cleanupFailedChildLease(
  launched: LaunchedDaemonChild,
  pidPath: string,
  error: unknown
): Promise<boolean> {
  const removeExitedPidRecord = () =>
    claimAndUnlinkDaemonPidFile(pidPath, (contents) => {
      const owner = parseDaemonPidOwner(contents)
      return !!owner && sameEndpointIdentity(owner, launched.identity)
    })
  let terminatedBySignal = false
  if (error instanceof DaemonEndpointOwnershipError) {
    terminatedBySignal = await terminateLaunchedDaemonChild(launched.child)
    if (terminatedBySignal) {
      takeLastDaemonExit(undefined, launched.identity)
    }
  } else if (!childProcessHasExited(launched.child)) {
    launched.child.once('exit', () => void removeExitedPidRecord())
    return false
  }
  await removeExitedPidRecord()
  return terminatedBySignal
}
