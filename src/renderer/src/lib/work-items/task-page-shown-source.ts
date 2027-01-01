import { isWebClientLocation } from '@/app-shell/platform/web-client-location'
import type { AppState } from '@/store/types'
import {
  normalizeVisibleTaskProviders,
  resolveVisibleTaskProvider,
  restoreAvailableDefaultTaskProvider,
  type TaskProvider
} from '../../../../shared/work-items/task-providers'

/** The source Tasks shows for a requested one: hidden providers fall back as the page resolves them. */
export function taskPageShownSource(
  state: Pick<AppState, 'settings' | 'preflightStatus' | 'linearStatus'>,
  requested: TaskProvider | undefined
): TaskProvider {
  const visibleTaskProviders = restoreAvailableDefaultTaskProvider(
    normalizeVisibleTaskProviders(state.settings?.visibleTaskProviders),
    {
      gitlabInstalled: state.preflightStatus?.glab?.installed === true,
      linearConnected: state.linearStatus?.connected === true,
      localTasksSupported: !isWebClientLocation()
    },
    state.settings?.defaultTaskSource
  )
  return resolveVisibleTaskProvider(
    requested ?? state.settings?.defaultTaskSource,
    visibleTaskProviders
  )
}
