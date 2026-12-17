import { isRepoOnCatalogHost } from '../../../../../shared/execution-host/execution-host'
import {
  getRecipeSetupScriptPromptDismissalKey,
  getSetupScriptPromptDismissalKey
} from '../../../runtime/repo-hooks/setup-script-prompt'
import { getEphemeralVmCheckoutIdentity } from '../ephemeral-vm/ephemeral-vm-lifecycle'
import type { UISlice, UISliceGet, UISliceSet } from './ui-slice-contract'

export function createSetupScriptPromptDismissalActions(
  set: UISliceSet,
  get: UISliceGet
): Partial<UISlice> {
  // Only new clicks may acquire a recipe owner. Older checkout choices stay checkout-local.
  const awaitingOwner = new Map<string, string>()

  function applyDismissals(checkout?: string): void {
    if (!checkout && !awaitingOwner.size) {
      return
    }
    const { setupScriptPromptDismissedRepoIds, ephemeralVmRuntimesByWorkspaceId, repos } = get()
    const keys = new Set(setupScriptPromptDismissedRepoIds)
    if (checkout) {
      keys.add(getSetupScriptPromptDismissalKey(checkout))
    }
    for (const [identity, workspaceId] of awaitingOwner) {
      if (!keys.has(getSetupScriptPromptDismissalKey(identity))) {
        awaitingOwner.delete(identity)
        continue
      }
      const vm = ephemeralVmRuntimesByWorkspaceId[workspaceId]
      if (
        vm?.sourceRepoId &&
        getEphemeralVmCheckoutIdentity(vm) === identity &&
        repos.some((repo) => repo.id === vm.sourceRepoId && isRepoOnCatalogHost(repo))
      ) {
        keys.add(getRecipeSetupScriptPromptDismissalKey(vm.sourceRepoId))
        awaitingOwner.delete(identity)
      }
    }
    if (keys.size !== setupScriptPromptDismissedRepoIds.length) {
      const update = { setupScriptPromptDismissedRepoIds: [...keys] }
      window.api.ui.set(update).catch(console.error)
      set(update)
    }
  }

  return {
    setupScriptPromptDismissedRepoIds: [],
    dismissSetupScriptPrompt: (identity, workspaceId) => {
      if (workspaceId) {
        awaitingOwner.set(identity, workspaceId)
      }
      applyDismissals(identity)
    },
    resolvePendingSetupScriptDismissals: () => applyDismissals()
  }
}
