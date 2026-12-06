import type { TabViewModeChange } from '../../../shared/workspace-layout/tab-view-mode-change'

export type TabViewModeUiApi = {
  /** Absent while an older preload lingers through an in-place renderer reload. */
  onSetTabViewMode?: (callback: (data: TabViewModeChange) => void) => () => void
}
