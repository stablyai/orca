import { BrowserWindow, dialog, type WebContents } from 'electron'
import { relaunchApp, type AppRelaunchReason } from '../../startup/quit/app-relaunch'
import { quitProcess } from '../../startup/quit/process-quit-request'
import { translateMain } from '../../i18n/main-i18n'
import type { OrcaProfileAppExit } from '../../../shared/orca-profiles/orca-profiles'

type ProfileRelaunchReason = Extract<AppRelaunchReason, `profile-${string}`>

async function showReopenOrcaNotice(sender: WebContents, title: string): Promise<void> {
  const window = sender.isDestroyed() ? null : BrowserWindow.fromWebContents(sender)
  // Skip headless and hidden windows so the notice cannot hold the quit open unseen.
  if (!window?.isVisible()) {
    return
  }
  await dialog.showMessageBox(window, {
    type: 'info',
    buttons: [translateMain('orcaProfiles.reopenNotice.okButton', 'OK')],
    defaultId: 0,
    title,
    message: title,
    detail: translateMain('orcaProfiles.reopenNotice.detail', 'Reopen Orca to finish.')
  })
}

/** Pass reopenNoticeTitle only when the change committed; a failed relaunch then tells the user to reopen Orca. */
export function scheduleProfileRelaunch(
  reason: ProfileRelaunchReason,
  sender: WebContents,
  reopenNoticeTitle?: string
): OrcaProfileAppExit {
  if (!sender.isDestroyed()) {
    sender.send('app:restart-committed')
  }
  // Normal quit preserves renderer scrollback, PTY teardown, stats flush and final daemon checkpoints.
  const scheduleQuit = (): void => {
    setTimeout(quitProcess, 150)
  }
  try {
    relaunchApp(reason)
  } catch {
    // The profile change cannot be undone, so Orca still quits; relaunchApp recorded the failure.
    if (reopenNoticeTitle) {
      void showReopenOrcaNotice(sender, reopenNoticeTitle)
        .catch(() => {})
        .then(scheduleQuit)
    } else {
      scheduleQuit()
    }
    return 'relaunch-failed'
  }
  scheduleQuit()
  return 'relaunching'
}
