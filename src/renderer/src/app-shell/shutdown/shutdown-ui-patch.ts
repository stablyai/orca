import type { PersistedUIState } from '#shared/orca-profiles/persisted-ui-state-types'
import type { AppState } from '@/store/types'
import { buildActiveViewUnloadPatch } from '../startup/active-view-persist'

type UiUnloadState = Parameters<typeof buildActiveViewUnloadPatch>[0] &
  Pick<
    AppState,
    'groupProjectsByHost' | 'persistedUIWriteBaseline' | 'persistedUIWriteInFlightCounts'
  >

export function buildUiUnloadPatch(state: UiUnloadState): Partial<PersistedUIState> {
  const patch = buildActiveViewUnloadPatch(state)
  const baseline = state.persistedUIWriteBaseline
  if (
    patch.activeView !== undefined &&
    baseline &&
    (state.groupProjectsByHost !== baseline.groupProjectsByHost ||
      state.persistedUIWriteInFlightCounts.groupProjectsByHost)
  ) {
    return { ...patch, groupProjectsByHost: state.groupProjectsByHost }
  }
  return patch
}
