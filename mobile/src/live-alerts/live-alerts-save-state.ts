import type { LiveAlertsPreferences } from './live-alerts-preferences'

/**
 * The settings switch's save state machine, kept out of the component so the rollback and retry
 * rules are testable. A failed save must not leave the switch showing a value the watcher never
 * received, and Retry must re-attempt the value the user asked for rather than just hiding the
 * notice.
 */
export type SaveState = {
  /** What the switch shows. */
  shown: LiveAlertsPreferences
  /** The value a failed save was trying to store, so Retry can apply it. */
  failed: LiveAlertsPreferences | null
  saving: boolean
}

export function initialSaveState(preferences: LiveAlertsPreferences): SaveState {
  return { shown: preferences, failed: null, saving: false }
}

/** The switch flipped to `next`: show it at once, then confirm or roll back on the result. */
export function beginSave(state: SaveState, next: LiveAlertsPreferences): SaveState {
  if (state.saving) {
    return state
  }
  return { shown: next, failed: null, saving: true }
}

/** The save persisted, so the shown value is the stored one and nothing is pending. */
export function saveSucceeded(state: SaveState, next: LiveAlertsPreferences): SaveState {
  return { shown: next, failed: null, saving: false }
}

/**
 * The save failed. Roll the switch back to what is actually stored and remember what was asked
 * for, so the notice can offer a real retry.
 */
export function saveFailed(
  state: SaveState,
  stored: LiveAlertsPreferences,
  attempted: LiveAlertsPreferences
): SaveState {
  return { shown: stored, failed: attempted, saving: false }
}

/** A load finished: adopt the stored value unless a save is in flight. */
export function adoptLoaded(state: SaveState, stored: LiveAlertsPreferences): SaveState {
  return state.saving ? state : { ...state, shown: stored }
}
