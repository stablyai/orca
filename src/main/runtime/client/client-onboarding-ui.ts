import { HEADLESS_RUNTIME_WINDOW_ID } from '../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import type { PersistedUIState } from '../../../shared/orca-profiles/persisted-ui-state-types'

// A headless client has no wizard. Keep the desktop delay intact if this host later opens a window.
export function clientOnboardingUI(
  ui: PersistedUIState,
  windowId: number | null
): PersistedUIState {
  return windowId === HEADLESS_RUNTIME_WINDOW_ID && ui.onboardingSettled === false
    ? { ...ui, onboardingSettled: true }
    : ui
}
