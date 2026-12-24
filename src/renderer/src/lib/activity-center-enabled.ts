import type { AppState } from '@/store/types'

/**
 * The Activity Center inbox (a rail button with its dot, the inbox list, and jumps to a workspace leaving it):
 * requires both the experimental Activity Center and experimental App rail settings.
 */
export function selectActivityInboxEnabled(
  state: Pick<AppState, 'settings'> & Partial<Pick<AppState, 'appRailIntroStage'>>
): boolean {
  // The intro previews the rail and its inbox together.
  if (state.appRailIntroStage === 'preview') {
    return true
  }
  return (
    state.settings?.experimentalActivityCenter === true &&
    state.settings?.experimentalAppRail === true
  )
}
