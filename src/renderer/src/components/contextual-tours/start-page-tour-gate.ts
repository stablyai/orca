import { isContextualTourAllowedForModal } from '@/lib/contextual-tours/contextual-tour-gate'
import { selectStartPageShown } from '@/store/slices/ui/start-page-state'
import type { AppState } from '@/store/types'
import { useAppStoreFields } from '@/store/use-app-store-keys'
import {
  getContextualTour,
  type ContextualTourId
} from '../../../../shared/feature-education/contextual-tours/contextual-tours'

/** The start page stands in for the create dialog, so while it is shown it holds back the same tours. */
export function isTourHeldByStartPage(
  id: ContextualTourId,
  state: Pick<AppState, 'activeView' | 'startPages'>
): boolean {
  return (
    selectStartPageShown(state) &&
    !isContextualTourAllowedForModal(getContextualTour(id), 'new-workspace-composer')
  )
}

export function useTourHeldByStartPage(id: ContextualTourId | null): boolean {
  return useAppStoreFields(
    ['activeView', 'startPages'],
    (state) => id !== null && isTourHeldByStartPage(id, state)
  )
}
