import type { AppState } from '@/store/types'
import { getReadyPluginTaskSources } from './active-plugin-task-sources-registry'
import {
  isPluginTaskSourceId,
  normalizeVisibleTaskProviders,
  resolveVisibleTaskProvider,
  resolveVisibleTaskSource,
  restoreAvailableDefaultTaskProvider,
  type TaskSourceId
} from '../../../../shared/work-items/task-providers'

/** The source Tasks shows for a requested one: hidden providers and disabled plugins fall back as the page resolves them. */
export function taskPageShownSource(
  state: Pick<AppState, 'settings' | 'preflightStatus' | 'linearStatus'>,
  requested: TaskSourceId | undefined
): TaskSourceId {
  const preferred = requested ?? state.settings?.defaultTaskSource
  const visibleTaskProviders = restoreAvailableDefaultTaskProvider(
    normalizeVisibleTaskProviders(state.settings?.visibleTaskProviders),
    {
      gitlabInstalled: state.preflightStatus?.glab?.installed === true,
      linearConnected: state.linearStatus?.connected === true
    },
    state.settings?.defaultTaskSource
  )
  if (isPluginTaskSourceId(preferred)) {
    const activePluginSources = getReadyPluginTaskSources()
    if (activePluginSources === null) {
      return preferred
    }
    const visibleTaskSources: TaskSourceId[] = [...visibleTaskProviders, ...activePluginSources]
    return resolveVisibleTaskSource(preferred, visibleTaskSources)
  }
  return resolveVisibleTaskProvider(preferred, visibleTaskProviders)
}
