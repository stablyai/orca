import type { AppState } from '@/store/types'
import {
  normalizeDesktopTaskProviders,
  resolveVisibleTaskProvider,
  restoreAvailableDefaultTaskProvider,
  type DesktopTaskProvider
} from '../../../../shared/work-items/task-providers'

/** The source Tasks shows for a requested one: hidden providers fall back as the page resolves them. */
export function taskPageShownSource(
  state: Pick<AppState, 'settings' | 'preflightStatus' | 'linearStatus'>,
  requested: DesktopTaskProvider | undefined
): DesktopTaskProvider {
  const visibleTaskProviders = restoreAvailableDefaultTaskProvider(
    normalizeDesktopTaskProviders(state.settings?.visibleTaskProviders),
    {
      gitlabInstalled: state.preflightStatus?.glab?.installed === true,
      linearConnected: state.linearStatus?.connected === true
    },
    state.settings?.defaultTaskSource
  )
  return resolveVisibleTaskProvider(
    requested ?? state.settings?.defaultTaskSource,
    visibleTaskProviders
  )
}
