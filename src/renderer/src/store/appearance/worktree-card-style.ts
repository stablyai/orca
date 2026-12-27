import type { GlobalSettings } from '../../../../shared/settings/global-settings-types'
import type { AppState } from '../types'

export type WorktreeCardStyle = 'classic' | 'v1' | 'v2' | 'tree'

export const WORKTREE_CARD_STYLES: readonly WorktreeCardStyle[] = ['classic', 'v1', 'v2', 'tree']

export function isWorktreeCardStyle(value: string): value is WorktreeCardStyle {
  return WORKTREE_CARD_STYLES.some((style) => style === value)
}

/** Minimal (v2), or Compact tree, which draws Minimal's card on one line. */
export function isMinimalWorktreeCardStyle(
  style: WorktreeCardStyle | null
): style is 'v2' | 'tree' {
  return style === 'v2' || style === 'tree'
}

export type DrawnWorktreeCardStyleState = Pick<AppState, 'settings' | 'worktreeCardsIntroChoice'>

export function selectSavedWorktreeCardStyle(
  settings:
    | Partial<
        Pick<
          GlobalSettings,
          | 'experimentalNewWorktreeCardStyle'
          | 'experimentalWorktreeCardV2'
          | 'worktreeCardCompactTree'
        >
      >
    | null
    | undefined
): WorktreeCardStyle {
  if (settings?.experimentalNewWorktreeCardStyle !== true) {
    return 'classic'
  }
  if (settings.experimentalWorktreeCardV2 !== true) {
    return 'v1'
  }
  return settings.worktreeCardCompactTree === true ? 'tree' : 'v2'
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

/** Whether the sidebar draws Minimal (v2) cards, on one line in Compact tree. */
export function selectDrawsWorktreeCardV2(state: DrawnWorktreeCardStyleState): boolean {
  return isMinimalWorktreeCardStyle(selectDrawnWorktreeCardStyle(state))
}

/** Whether the sidebar draws Compact tree. */
export function selectDrawsWorktreeCardTree(state: DrawnWorktreeCardStyleState): boolean {
  return selectDrawnWorktreeCardStyle(state) === 'tree'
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
          | 'worktreeCardCompactTree'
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
): Pick<
  GlobalSettings,
  'experimentalNewWorktreeCardStyle' | 'experimentalWorktreeCardV2' | 'worktreeCardCompactTree'
> {
  return {
    experimentalNewWorktreeCardStyle: style !== 'classic',
    experimentalWorktreeCardV2: isMinimalWorktreeCardStyle(style),
    worktreeCardCompactTree: style === 'tree'
  }
}
