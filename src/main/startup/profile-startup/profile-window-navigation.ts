import type { WebContents } from 'electron'
import { ORCA_PROFILE_SWITCHED_CHANNEL } from '../../../shared/orca-profiles/orca-profiles'
import { getProfileUIWindows } from './profile-ui-windows'

/** A committed index is irreversible: renderer guards may not veto its matching navigation. */
export function reloadCommittedProfileWindow(contents: WebContents): void {
  if (contents.isDestroyed()) {
    return
  }
  const allowNavigation = (event: Electron.Event): void => event.preventDefault()
  contents.once('will-prevent-unload', allowNavigation)
  contents.once('did-finish-load', () => {
    contents.removeListener('will-prevent-unload', allowNavigation)
  })
  contents.reload()
}

export function navigateCommittedProfileWindows(warning: boolean): void {
  for (const window of getProfileUIWindows()) {
    const contents = window.webContents
    if (contents.isDestroyed()) {
      continue
    }
    try {
      contents.send(ORCA_PROFILE_SWITCHED_CHANNEL, warning)
    } catch (error) {
      console.warn('[profile-swap] Completion notification failed:', error)
    }
    try {
      reloadCommittedProfileWindow(contents)
    } catch (error) {
      console.error('[profile-swap] Committed window reload failed:', error)
    }
  }
}
