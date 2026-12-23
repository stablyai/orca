import type { AppState } from '@/store/types'
import {
  isPluginTaskSourceId,
  normalizeVisibleTaskProviders,
  resolveVisibleTaskProvider,
  restoreAvailableDefaultTaskProvider,
  type TaskSourceId
} from '../../../../shared/work-items/task-providers'

/** The source Tasks shows for a requested one: hidden providers fall back as the page resolves them. */
export function taskPageShownSource(
  state: Pick<AppState, 'settings' | 'preflightStatus' | 'linearStatus'>,
  requested: TaskSourceId | undefined
): TaskSourceId {
  const preferred = requested ?? state.settings?.defaultTaskSource
  if (isPluginTaskSourceId(preferred)) {
    return preferred
  }
  const visibleTaskProviders = restoreAvailableDefaultTaskProvider(
    normalizeVisibleTaskProviders(state.settings?.visibleTaskProviders),
    {
      gitlabInstalled: state.preflightStatus?.glab?.installed === true,
      linearConnected: state.linearStatus?.connected === true
    },
    state.settings?.defaultTaskSource
  )
  return resolveVisibleTaskProvider(preferred, visibleTaskProviders)
}
