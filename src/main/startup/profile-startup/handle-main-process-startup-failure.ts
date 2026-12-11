import { app, clipboard, dialog } from 'electron'
import { isBackgroundLaunch } from '../../window/activation/foreground-activation-policy'
import { mainProcessState as state } from '../main-process-state'
import {
  formatProfileStateStartupFailure,
  isDivergedProfileStateFailure,
  profileStateStartupFailureClass
} from '../../persistence/profile-state/startup/profile-state-startup-failure'
import { recordDurableCrashBreadcrumb } from '../../crash-reporting/breadcrumbs/durable-crash-breadcrumb'
import {
  chooseProfileStateCopy,
  chooseProfileStateRepair,
  presentProfileStateStartupRecoveryDialog,
  readProfileStateCopySavedTimes
} from '../../persistence/profile-state/startup/profile-state-startup-recovery-dialog'
import { profileStateDesktopRecoveryArgs } from './profile-state-recovery-preflight'
import { profileStateRepairSectionApproval } from '../../../shared/orca-profiles/profile-state-recovery-command'
import { prepareEarlyMainUiLanguage, translateMain } from '../../i18n/main-i18n'
import { ProfileStateRecoveryRequiredError } from '../../persistence/profile-state/recovery/profile-state-recovery-required'
import { getProfileUserDataPath } from '../../orca-profiles/profile-storage-paths'

/** Formats, logs, and presents interactive recovery dialogs when main startup fails before ready. */
export async function handleMainProcessStartupFailure(error: unknown): Promise<void> {
  const detail = error instanceof Error ? error.message : String(error)
  const message =
    formatProfileStateStartupFailure(error) ?? `Orca could not finish starting: ${detail}`
  const failureClass = profileStateStartupFailureClass(error)
  if (failureClass !== undefined) {
    recordDurableCrashBreadcrumb('profile_state_startup_failed', {
      failure_class: failureClass
    })
  }
  console.error(`[profile-state] ${message}`)
  if (!state.isServeMode && !isBackgroundLaunch()) {
    try {
      await prepareEarlyMainUiLanguage()
      const userDataPath = getProfileUserDataPath()
      if (isDivergedProfileStateFailure(error)) {
        const choice = await chooseProfileStateCopy({
          ...readProfileStateCopySavedTimes(userDataPath),
          showMessageBox: (options) => dialog.showMessageBox(options),
          translate: translateMain
        })
        if (choice !== undefined) {
          // Recovery needs both profile locks, which only a fresh process can own safely.
          app.relaunch({
            args: profileStateDesktopRecoveryArgs(process.argv, {
              userDataPath,
              selector: { kind: choice }
            })
          })
        }
        app.exit(1)
        return
      }
      if (
        error instanceof ProfileStateRecoveryRequiredError &&
        error.repairableSections !== undefined
      ) {
        const sections = error.repairableSections
        if (
          await chooseProfileStateRepair({
            sections,
            showMessageBox: (options) => dialog.showMessageBox(options),
            translate: translateMain
          })
        ) {
          app.relaunch({
            args: profileStateDesktopRecoveryArgs(process.argv, {
              userDataPath,
              profileId: error.profileId,
              selector: {
                kind: 'repair',
                sections: sections.map(profileStateRepairSectionApproval)
              }
            })
          })
        }
        app.exit(1)
        return
      }
      await presentProfileStateStartupRecoveryDialog({
        message:
          formatProfileStateStartupFailure(error, translateMain) ??
          translateMain(
            'startupFailure.finishFailed',
            'Orca could not finish starting: {{detail}}',
            { detail }
          ),
        ...(failureClass === 'recovery-required' || failureClass === 'ambiguous-authority'
          ? { recoveryCommand: 'orca profile state exports' }
          : {}),
        showMessageBox: (options) => dialog.showMessageBox(options),
        copyToClipboard: (text) => clipboard.writeText(text),
        translate: translateMain
      })
    } catch (dialogError) {
      console.warn('[profile-state] Recovery dialog failed; exiting safely:', dialogError)
    }
  }
  app.exit(1)
}
