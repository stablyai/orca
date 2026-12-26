/** How a phone's, or a paired client's, request prepares the server it is relayed to. */
import type { RelayedClientAudience } from '../../../../shared/remote-runtime/relay/relayed-client-audience'
import { RECIPE_VM_PHONE_OPEN_HOLD_MS } from '../../../../shared/remote-runtime/recipe-vm-wake'
import type { ManagedRuntimeCallPreparation } from '../managed-orcad/runtime-environment-managed-tunnel'

// Why: a WSL host is this desktop's own distro; a phone reaches it only while it already runs.
// A phone's open of a sleeping recipe VM is answered before the phone itself gives up.
// Relayed by exact saved id: a server merely named like a removed one's id is never reached for it.
export const PHONE_CALL_PREPARATION: ManagedRuntimeCallPreparation = {
  wslStart: 'never',
  recipeVmHoldMs: RECIPE_VM_PHONE_OPEN_HOLD_MS,
  exactId: true
}

export function relayedCallPreparation(request: {
  audience?: RelayedClientAudience
  /** A paired client's poll (its catalog load, status sync): never a wake of an idle-stopped host. */
  background?: boolean
  personAsked?: boolean
}): ManagedRuntimeCallPreparation {
  return {
    ...PHONE_CALL_PREPARATION,
    ...(request.background ? { background: true } : {}),
    ...(request.audience === 'computer' ? { audience: request.audience } : {}),
    ...(request.personAsked ? { personAsked: true } : {})
  }
}
