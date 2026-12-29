import { selectStartPageShown, shownStartPage } from '@/store/slices/ui/start-page-state'
import type { AppState } from '@/store/types'
import { useAppStoreFields } from '@/store/use-app-store-keys'
import type { ContextualTourId } from '#shared/feature-education/contextual-tours/contextual-tours'

/** A new user meets the sidebar there; otherwise only the setup guide walks through its own start page. */
export function isTourHeldByStartPage(
  state: Pick<AppState, 'activeView' | 'startPages'>,
  id?: ContextualTourId | null,
  source?: string | null
): boolean {
  if (id === 'unified-sidebar' || !selectStartPageShown(state)) {
    return false
  }
  return !(
    id === 'workspace-creation' &&
    source === 'setup_guide_parallel_work' &&
    shownStartPage(state.startPages)?.data.contextualTourSource === source
  )
}

export function useTourHeldByStartPage(
  id?: ContextualTourId | null,
  source?: string | null
): boolean {
  return useAppStoreFields(['activeView', 'startPages'], (state) =>
    isTourHeldByStartPage(state, id, source)
  )
}
