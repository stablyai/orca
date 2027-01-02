import { wireManagedServerForgetLocal } from '../../runtime/rpc/methods/managed-servers-local'
import { createManagedOrcadActions } from '../../runtime/environments/managed-orcad/managed-orcad-actions'
import { clearManagedServerNotes } from '../../runtime/environments/managed-orcad/runtime-environment-managed-tunnel'
import { invalidateRuntimeEnvironmentTransport } from '../../runtime/environments/saved-runtime-environments'
import { clearPublishedManagedServer } from '../../ssh/application/ssh-renderer-broadcast'
import type { Store } from '../../persistence/loading-store/store'

// The forget half of Settings' Forget… for headless serve, which registers no managed-server actions.
export function wireHeadlessServeForgetLocal(store: Store, userDataPath: () => string): void {
  const actions = createManagedOrcadActions({
    getUserDataPath: userDataPath,
    getActiveEnvironmentId: () => store.getSettings().activeRuntimeEnvironmentId,
    invalidateTransport: invalidateRuntimeEnvironmentTransport,
    clearHostServerNotes: clearManagedServerNotes,
    clearHostServerStatus: clearPublishedManagedServer,
    store
  })
  wireManagedServerForgetLocal((selector) => actions.forget(selector))
}
