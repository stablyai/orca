import type { StateCreator } from 'zustand'
import type { AppState } from '../../types'

type StorePartial =
  | AppState
  | Partial<AppState>
  | ((state: AppState) => AppState | Partial<AppState>)

type SettingsViewState = Pick<
  AppState,
  'activeView' | 'settingsWindowOpen' | 'settingsWindowMaximized' | 'previousViewBeforeSettings'
>

const KEYS = ['activeView', 'settingsWindowOpen', 'settingsWindowMaximized'] as const

/** Keeps activeView 'settings' equivalent to open-and-maximized Settings, the way the full page was the settings view. */
export function settingsViewCorrection(
  prev: SettingsViewState,
  next: SettingsViewState
): Partial<SettingsViewState> | null {
  const wasPage = prev.settingsWindowOpen && prev.activeView === 'settings'
  const shown = next.settingsWindowOpen && next.settingsWindowMaximized
  if (next.activeView === 'settings') {
    if (shown) {
      return null
    }
    if (wasPage) {
      return { activeView: next.previousViewBeforeSettings }
    }
    // A page closing back to 'settings' reopens it, as returning to the full page did.
    return { settingsWindowOpen: true, settingsWindowMaximized: true }
  }
  if (!shown) {
    return null
  }
  // Navigating off maximized Settings leaves it, as leaving the full page did; reopening it maximized makes it the view.
  return wasPage
    ? { settingsWindowOpen: false }
    : { activeView: 'settings', previousViewBeforeSettings: next.activeView }
}

export function withSettingsWindowViewPolicy(
  createState: StateCreator<AppState, [], []>
): StateCreator<AppState, [], []> {
  return (set, get, api) => {
    const correct = (state: AppState, requested: AppState | Partial<AppState>) => {
      const correction = settingsViewCorrection(state, { ...state, ...requested })
      return correction ? { ...requested, ...correction } : requested
    }
    const wrap = (write: typeof set): typeof set => {
      const wrapped = (partial: StorePartial, replace?: boolean): void => {
        if (replace === true) {
          write((state) => {
            const requested = typeof partial === 'function' ? partial(state) : partial
            // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: replace=true passes a complete AppState and the correction only overrides its fields.
            return correct(state, requested) as AppState
          }, true)
          return
        }
        if (typeof partial !== 'function' && !KEYS.some((key) => Object.hasOwn(partial, key))) {
          write(partial)
          return
        }
        write((state) => correct(state, typeof partial === 'function' ? partial(state) : partial))
      }
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: named parameters implement both Zustand setState overloads.
      return wrapped as typeof set
    }
    api.setState = wrap(api.setState)
    return createState(wrap(set), get, api)
  }
}
