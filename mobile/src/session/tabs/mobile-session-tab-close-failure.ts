import { EDITOR_TAB_UNSAVED_DRAFT_ERROR } from '../../../../src/shared/workspace-layout/client-views/session-tab-close'
import { translate } from '../../i18n/mobile-i18n'

/** What to tell the user when the host kept a tab they closed. */
export function mobileSessionTabCloseFailure(error?: { code: string; message: string }): string {
  if (error?.message === EDITOR_TAB_UNSAVED_DRAFT_ERROR) {
    return translate(
      'session.useCloseActions.closeFailedUnsavedChanges',
      "Couldn't close the tab. This file has unsaved changes on your computer. Save or close it there."
    )
  }
  return error?.code === 'runtime_unavailable'
    ? translate(
        'session.useCloseActions.closeFailedDesktopNotReady',
        "Couldn't close the tab. Orca on your computer is still loading. Try again in a moment."
      )
    : translate('session.useCloseActions.closeFailed', "Couldn't close the tab. Try again.")
}
