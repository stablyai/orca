import type { PersistedUIState } from '#shared/orca-profiles/persisted-ui-state-types'
import type { AppStoreSet } from '../../types'
import type { UISlice } from './ui-slice-contract'
import { preserveStringArrayIdentity } from './ui-slice-hydration-array-identity'

export function hydratePinnedProjects(
  ui: PersistedUIState,
  current: readonly string[]
): Pick<UISlice, 'pinnedProjectIds'> {
  const ids = Array.isArray(ui.pinnedProjectIds) ? ui.pinnedProjectIds : []
  return { pinnedProjectIds: preserveStringArrayIdentity(current, [...new Set(ids)]) }
}

export function createUiPinnedProjectActions(set: AppStoreSet): Partial<UISlice> {
  return {
    pinnedProjectIds: [],
    setPinnedProjectIds: (ids) => {
      const pinnedProjectIds = [...ids]
      set({ pinnedProjectIds })
      window.api.ui.set({ pinnedProjectIds }).catch(console.error)
    }
  }
}
