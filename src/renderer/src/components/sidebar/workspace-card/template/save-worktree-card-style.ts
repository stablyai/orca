import { useAppStore } from '@/store'
import type { GlobalSettings } from '../../../../../../shared/settings/global-settings-types'
import {
  selectSavedWorktreeCardStyle,
  worktreeCardStyleSettingsPatch,
  type WorktreeCardStyle
} from '@/store/appearance/worktree-card-style'
import {
  trackWorktreeCardStyleChanged,
  type WorktreeCardStyleChangeSource
} from './worktree-card-style-telemetry'

/** Saves a Card style pick; once it lands, closes any intro preview and records real changes. */
export function saveWorktreeCardStyle(
  style: WorktreeCardStyle,
  source: WorktreeCardStyleChangeSource,
  updateSettings: (updates: Partial<GlobalSettings>) => void | Promise<void>
): void {
  const previous = selectSavedWorktreeCardStyle(useAppStore.getState().settings)
  void Promise.resolve(updateSettings(worktreeCardStyleSettingsPatch(style))).then(() => {
    const state = useAppStore.getState()
    // Why: a failed or overtaken save must not close the preview or log a change that didn't stick.
    if (selectSavedWorktreeCardStyle(state.settings) !== style) {
      return
    }
    state.setWorktreeCardsIntroChoice(null)
    if (style !== previous) {
      trackWorktreeCardStyleChanged(style, source)
    }
  })
}
