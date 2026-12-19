import type { PersistedUIState } from '../../../../shared/orca-profiles/persisted-ui-state-types'
import { buildActiveViewUnloadPatch } from '../startup/active-view-persist'

type UiUnloadState = Parameters<typeof buildActiveViewUnloadPatch>[0] & {
  groupProjectsByHost: boolean
}

export function buildUiUnloadPatch(state: UiUnloadState): Partial<PersistedUIState> {
  const patch = buildActiveViewUnloadPatch(state)
  return patch.activeView === undefined
    ? patch
    : { ...patch, groupProjectsByHost: state.groupProjectsByHost }
}
