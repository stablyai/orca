// Orca Cloud / recipe VMs: a stream (tabs, statuses) opened while the VM is already waking waits for that wake,
// as a call does, instead of being refused and left to the renderer's backoff (which can outlast the wake and
// leave the woken pane dead). Bounded by the in-flight hold, not the setup timeout: a stream is long-lived and
// starts once the server answers. Kept out of runtime-environment-managed-tunnel.ts so tests that mock that
// module keep upstream's surface.
import { resolveEnvironment } from '../../../../shared/remote-runtime/host-store/runtime-environment-store'
import { recipeVmWakeIntentFor } from '../../../../shared/remote-runtime/recipe-vm-wake'
import { getRecipeVmWaker } from '../../../runtime/workspaces/sleep/recipe-vm-waker-registry'
import type { ManagedRuntimeCallPreparation } from './runtime-environment-managed-tunnel'
import {
  RECIPE_VM_IN_FLIGHT_WAKE_HOLD_MS,
  awaitRecipeVmInFlightWake
} from './runtime-environment-recipe-vm-wake-hold'

export async function holdSubscriptionForRecipeVmWake(
  userDataPath: string,
  selector: string,
  preparation: ManagedRuntimeCallPreparation | undefined,
  method: string,
  signal?: AbortSignal
): Promise<void> {
  // No waker means no VM can be waking (and no environment needs reading).
  if (recipeVmWakeIntentFor(method) !== 'none' || !getRecipeVmWaker()?.awaitWake) {
    return
  }
  await awaitRecipeVmInFlightWake(
    userDataPath,
    await resolveEnvironment(userDataPath, selector),
    Math.min(RECIPE_VM_IN_FLIGHT_WAKE_HOLD_MS, preparation?.recipeVmHoldMs ?? Infinity),
    signal
  )
}
