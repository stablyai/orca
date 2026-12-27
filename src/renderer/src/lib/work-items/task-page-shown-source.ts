import type { AppState } from '@/store/types'
import { selectTaskProviderAvailability } from '@/store/task-provider-connections'
import {
  normalizeVisibleTaskProviders,
  resolveVisibleTaskProvider,
  restoreAvailableDefaultTaskProvider,
  type TaskProvider
} from '../../../../shared/work-items/task-providers'

/** The source Tasks shows for a requested one: hidden providers fall back as the page resolves them. */
export function taskPageShownSource(
  state: AppState,
  requested: TaskProvider | undefined
): TaskProvider {
  const visibleTaskProviders = restoreAvailableDefaultTaskProvider(
    normalizeVisibleTaskProviders(state.settings?.visibleTaskProviders),
    selectTaskProviderAvailability(state),
    state.settings?.defaultTaskSource
  )
  return resolveVisibleTaskProvider(
    requested ?? state.settings?.defaultTaskSource,
    visibleTaskProviders
  )
}
