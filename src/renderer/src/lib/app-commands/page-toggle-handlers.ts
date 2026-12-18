import type { AppState } from '@/store/types'
import type { KeybindingActionId } from '../../../../shared/keybindings/types'

type PageToggleActionId = Extract<KeybindingActionId, 'view.automations' | 'view.activity'>
type PageView = 'automations' | 'activity'

// Why: a second queued fallback must close what the first opened, but a page opened any other way must stay.
const pageToggleFallbacksApplied: Record<PageToggleActionId, number> = {
  'view.automations': 0,
  'view.activity': 0
}

/** Opens the page, or returns to the previous view when it is already showing; never from Settings. */
export function createPageToggleHandlers(
  activeView: AppState['activeView'],
  getState: () => AppState,
  claim: (actionId: KeybindingActionId, run: () => void) => boolean
): [PageToggleActionId, () => boolean][] {
  const toggle = (
    actionId: PageToggleActionId,
    view: PageView
  ): [PageToggleActionId, () => boolean] => [
    actionId,
    () => {
      if (activeView === 'settings') {
        return false
      }
      const appliedBeforeKeypress = pageToggleFallbacksApplied[actionId]
      return claim(actionId, () => {
        const current = getState().activeView
        const earlierQueuedFallbackApplied =
          pageToggleFallbacksApplied[actionId] > appliedBeforeKeypress
        // Why: a replacement can fail after the user leaves the view that was active at the keypress.
        if (current !== activeView && !(earlierQueuedFallbackApplied && current === view)) {
          return
        }
        const store = getState()
        const open = view === 'automations' ? store.openAutomationsPage : store.openActivityPage
        const close = view === 'automations' ? store.closeAutomationsPage : store.closeActivityPage
        if (current === view) {
          close()
        } else {
          open()
        }
        pageToggleFallbacksApplied[actionId] += 1
      })
    }
  ]
  return [toggle('view.automations', 'automations'), toggle('view.activity', 'activity')]
}
