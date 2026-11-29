import { app, dialog, type BrowserWindow } from 'electron'
import { translateMain } from '../i18n/main-i18n'
import { SCHEMA_VERSION } from '../../shared/orca-profiles/constants'
import { compareAppVersions } from '../../shared/app-lifecycle/identity/app-version'
import { assertLocalBuildCompatibility } from './local-build-compatibility'
import { loadLocalBuildCandidate, type LocalBuildCandidate } from './local-build-candidate'

export async function chooseLocalBuild(
  getMainWindow: () => BrowserWindow | null
): Promise<LocalBuildCandidate | null> {
  const openDialogOptions: Electron.OpenDialogOptions = {
    title: translateMain('localBuild.chooseTitle', 'Choose a Local Kairo Build'),
    buttonLabel: translateMain('localBuild.chooseButton', 'Choose Build'),
    properties: ['openFile'],
    filters: [
      {
        name: translateMain('localBuild.manifestFilter', 'Kairo update manifest'),
        extensions: ['yml']
      }
    ]
  }
  const openParent = getMainWindow()
  const selection = await (openParent && !openParent.isDestroyed()
    ? dialog.showOpenDialog(openParent, openDialogOptions)
    : dialog.showOpenDialog(openDialogOptions))
  const manifestPath = selection.filePaths[0]
  if (selection.canceled || !manifestPath) {
    return null
  }
  const candidate = await loadLocalBuildCandidate(manifestPath, process.arch)
  try {
    if (compareAppVersions(candidate.version, app.getVersion()) === 0) {
      throw new Error(
        translateMain(
          'localBuild.sameVersionError',
          'This build has the same version as the running app. Run pn build:mac again to create a uniquely versioned build.'
        )
      )
    }
    const compatibility = await assertLocalBuildCompatibility(candidate.compatibility)
    const terminalSummary =
      compatibility.liveTerminalCount === 0
        ? translateMain('localBuild.noLiveTerminals', 'No live terminals need to reconnect.')
        : translateMain(
            'localBuild.liveTerminals',
            '{{count}} live terminals will reconnect after restart.',
            {
              count: compatibility.liveTerminalCount,
              defaultValue_one: '{{count}} live terminal will reconnect after restart.'
            }
          )
    const messageBoxOptions: Electron.MessageBoxOptions = {
      type: 'question',
      title: translateMain('localBuild.confirmTitle', 'Use Local Kairo Build?'),
      message: `${app.getVersion()} → ${candidate.version}`,
      detail: [
        terminalSummary,
        translateMain(
          'localBuild.schemaCompatibility',
          'Workspace cards and settings are compatible with state schema {{schemaVersion}}.',
          { schemaVersion: SCHEMA_VERSION }
        ),
        '',
        translateMain(
          'localBuild.signatureRequirement',
          'The build must have the same valid code signature as Kairo or installation will stop.'
        )
      ].join('\n'),
      buttons: [
        translateMain('localBuild.useButton', 'Use Local Build'),
        translateMain('localBuild.cancelButton', 'Cancel')
      ],
      defaultId: 0,
      cancelId: 1,
      noLink: true
    }
    const confirmationParent = getMainWindow()
    const confirmation = await (confirmationParent && !confirmationParent.isDestroyed()
      ? dialog.showMessageBox(confirmationParent, messageBoxOptions)
      : dialog.showMessageBox(messageBoxOptions))
    if (confirmation.response === 0) {
      return candidate
    }
  } catch (error) {
    await candidate.close()
    throw error
  }
  await candidate.close()
  return null
}
