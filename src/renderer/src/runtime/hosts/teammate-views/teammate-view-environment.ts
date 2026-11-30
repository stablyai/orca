// The environment a viewed teammate's workspace runs on (`teammateViewOwner`): main answers it
// in-process as one more device of theirs. It is no paired host: no catalog, host list, status map
// or poll holds it, so nothing syncs its host's catalog over it. What the paired paths read of it
// is answered here.
import type { RuntimeStatus } from '../../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import { isTeammateViewOwner } from '../../../../../shared/workspace/identity/teammate-view-owner-name'
import { runtimeCompatibilityChecks } from '../../rpc/compatibility/runtime-compatibility-cache'

/** Whether an environment is a view: its calls run as one more of a teammate's devices. */
export function isTeammateViewEnvironment(environmentId: string): boolean {
  return isTeammateViewOwner(environmentId)
}

/** The view's status as its device's `status.get` answered it, once probed; null for any other host. */
export function teammateViewStatus(environmentId: string): RuntimeStatus | null {
  return isTeammateViewEnvironment(environmentId)
    ? (runtimeCompatibilityChecks.get(environmentId)?.status ?? null)
    : null
}
