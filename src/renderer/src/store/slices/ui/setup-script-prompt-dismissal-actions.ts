import { translate } from '@/i18n/i18n'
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
  const saving = new Set<string>()

  async function applyDismissals(checkout?: string): Promise<void> {
    if (!checkout && !awaitingOwner.size) {
      return
    }
    const { setupScriptPromptDismissedRepoIds, ephemeralVmRuntimesByWorkspaceId, repos } = get()
    const known = new Set(setupScriptPromptDismissedRepoIds)
    const added = new Set<string>()
    const resolved = new Map<string, string>()
    if (checkout) {
      const key = getSetupScriptPromptDismissalKey(checkout)
      if (!known.has(key)) {
        added.add(key)
      }
    }
    for (const [identity, workspaceId] of awaitingOwner) {
      const key = getSetupScriptPromptDismissalKey(identity)
      if (saving.has(key)) {
        continue
      }
      if (!known.has(key) && !added.has(key)) {
        awaitingOwner.delete(identity)
        continue
      }
      const vm = ephemeralVmRuntimesByWorkspaceId[workspaceId]
      if (
        vm?.sourceRepoId &&
        getEphemeralVmCheckoutIdentity(vm) === identity &&
        repos.some((repo) => repo.id === vm.sourceRepoId && isRepoOnCatalogHost(repo))
      ) {
        const recipe = getRecipeSetupScriptPromptDismissalKey(vm.sourceRepoId)
        if (saving.has(recipe)) {
          continue
        }
        if (known.has(recipe)) {
          awaitingOwner.delete(identity)
        } else {
          added.add(recipe)
          resolved.set(identity, workspaceId)
        }
      }
    }
    if (!added.size) {
      return
    }
    const update = { setupScriptPromptDismissedRepoIds: [...known, ...added] }
    for (const key of added) {
      saving.add(key)
    }
    set(update)
    const { ui } = window.api
    let accepted = false
    try {
      // The web fallback proxy fabricates a callable for missing methods.
      if ('addSetupScriptPromptDismissals' in ui && ui.addSetupScriptPromptDismissals) {
        accepted = await ui.addSetupScriptPromptDismissals([...added])
      } else {
        await ui.set(update)
        accepted = true
      }
    } catch (error) {
      console.error(error)
    }
    for (const key of added) {
      saving.delete(key)
    }
    if (accepted) {
      for (const [identity, workspaceId] of resolved) {
        if (awaitingOwner.get(identity) === workspaceId) {
          awaitingOwner.delete(identity)
        }
      }
      // The VM may have attached while the checkout write was in flight.
      if (checkout && awaitingOwner.has(checkout)) {
        void applyDismissals()
      }
      return
    }
    // Keep a previously saved checkout pending so the next lifecycle read retries its recipe.
    set((state) => ({
      setupScriptPromptDismissedRepoIds: state.setupScriptPromptDismissedRepoIds.filter(
        (key) => !added.has(key)
      )
    }))
    if (checkout) {
      awaitingOwner.delete(checkout)
      const { toast } = await import('sonner')
      toast.error(
        translate('setupScriptPrompt.choiceFailed', "Couldn't save your choice. Try again.")
      )
    }
  }

  return {
    setupScriptPromptDismissedRepoIds: [],
    dismissSetupScriptPrompt: (identity, workspaceId) => {
      if (workspaceId) {
        awaitingOwner.set(identity, workspaceId)
      }
      void applyDismissals(identity)
    },
    resolvePendingSetupScriptDismissals: () => void applyDismissals()
  }
}
