import type { GlobalSettings } from '../../../../shared/settings/global-settings-types'
import type { AppState } from '../types'

export type WorktreeCardStyle = 'classic' | 'v1' | 'v2'

export const WORKTREE_CARD_STYLES: readonly WorktreeCardStyle[] = ['classic', 'v1', 'v2']

export function isWorktreeCardStyle(value: string): value is WorktreeCardStyle {
  return WORKTREE_CARD_STYLES.some((style) => style === value)
}

export type DrawnWorktreeCardStyleState = Pick<AppState, 'settings' | 'worktreeCardsIntroChoice'>

export function selectSavedWorktreeCardStyle(
  settings:
    | Partial<
        Pick<GlobalSettings, 'experimentalNewWorktreeCardStyle' | 'experimentalWorktreeCardV2'>
      >
    | null
    | undefined
): WorktreeCardStyle {
  if (settings?.experimentalNewWorktreeCardStyle !== true) {
    return 'classic'
  }
  return settings.experimentalWorktreeCardV2 === true ? 'v2' : 'v1'
}

/**
 * Which card style the sidebar draws. The intro notes can preview a style without saving, so read
 * this instead of the setting anywhere cards are laid out, drawn, or fed data, or where a control
 * only applies to the drawn style. Toggles for the saved choice read `selectSavedWorktreeCardStyle`.
 */
export function selectDrawnWorktreeCardStyle(
  state: DrawnWorktreeCardStyleState
): WorktreeCardStyle {
  if (state.worktreeCardsIntroChoice !== null) {
    return state.worktreeCardsIntroChoice
  }
  return selectSavedWorktreeCardStyle(state.settings)
}

/** Whether the sidebar draws either experimental card style (v1 or v2). */
export function selectDrawsNewWorktreeCards(state: DrawnWorktreeCardStyleState): boolean {
  return selectDrawnWorktreeCardStyle(state) !== 'classic'
}

/** Whether the sidebar draws Minimal (v2) cards. */
export function selectDrawsWorktreeCardV2(state: DrawnWorktreeCardStyleState): boolean {
  return selectDrawnWorktreeCardStyle(state) === 'v2'
}

/** Whether the sidebar draws Minimal (v2) cards on one line each. */
export function selectDrawsSingleLineWorktreeCards(state: DrawnWorktreeCardStyleState): boolean {
  return selectDrawsWorktreeCardV2(state) && state.settings?.worktreeCardSingleLine === true
}

/** Existing profiles always see the Card style switcher; new profiles stay on Minimal unless moved off v2. */
export function isWorktreeCardStyleInSettings(
  settings:
    | Partial<
        Pick<
          GlobalSettings,
          | 'worktreeCardStyleInSettings'
          | 'experimentalNewWorktreeCardStyle'
          | 'experimentalWorktreeCardV2'
        >
      >
    | null
    | undefined
): boolean {
  // Why: another writer (e.g. an older paired client) can move a new profile off v2; keep a way back.
  return (
    settings?.worktreeCardStyleInSettings === true ||
    (settings != null && selectSavedWorktreeCardStyle(settings) !== 'v2')
  )
}

export function worktreeCardStyleSettingsPatch(
  style: WorktreeCardStyle
): Pick<GlobalSettings, 'experimentalNewWorktreeCardStyle' | 'experimentalWorktreeCardV2'> {
  if (style === 'classic') {
    return { experimentalNewWorktreeCardStyle: false, experimentalWorktreeCardV2: false }
  }
  return {
    experimentalNewWorktreeCardStyle: true,
    experimentalWorktreeCardV2: style === 'v2'
  }
}
