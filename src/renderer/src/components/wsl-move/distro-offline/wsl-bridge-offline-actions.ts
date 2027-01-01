import { useTranslate } from '@/i18n/use-translate'
import {
  useMoveBackAction,
  useMoveBackDestinationLabel
} from '@/app-shell/chrome/window-move-back-action'
import { isSecondaryAppWindow } from '@/lib/workspace/ownership/window-ownership-identity'
import { restartOrcaFromUi } from '@/lib/app-restart/restart-orca-from-ui'
import { copyClipboardText } from '@/lib/clipboard/copy-clipboard-text'
import { wslSetVersion2Command } from '#shared/remote-runtime/wsl-hosts/wsl-host-failure-copy'
import type { WslBridgeOfflineProject } from './OfflineWslProject'
import type { WslBridgeOfflineNextStep } from './wsl-bridge-offline'
import { refreshWslBridgeDistroRegistry } from '../wsl-bridge-distro-registry'
import { useWslBridgeHostSetupRunning } from '../wsl-bridge-host-setup'
import { moveWslBridgeDistro } from '../start-move/wsl-bridge-move-distro'
import { wslMoveSeeWhyNotLabel } from '../move-dialog/wsl-move-scope-refusal-copy'

export type WslBridgeOfflineAction = {
  id: 'copy' | 'check' | 'restart' | 'move' | 'drive' | 'add' | 'settings' | 'mainWindow'
  label: string
  /** The distro's host is being set up. */
  disabled?: boolean
  run: () => void | Promise<unknown>
}

/** What brings an offline project back, first the step itself; none where only Remove is left. */
export function useWslBridgeOfflineActions(
  step: WslBridgeOfflineNextStep,
  { distro, only, drive }: Pick<WslBridgeOfflineProject, 'distro' | 'only' | 'drive'>
): WslBridgeOfflineAction[] {
  const t = useTranslate()
  const settingUp = useWslBridgeHostSetupRunning(distro)
  const { movingBack, moveBack } = useMoveBackAction()
  const moveBackLabel = useMoveBackDestinationLabel()
  const checkAgain: WslBridgeOfflineAction = {
    id: 'check',
    label: t('wslMove.removalNotice.checkAgain', 'Check again'),
    run: () => refreshWslBridgeDistroRegistry({ fresh: true })
  }
  switch (step) {
    case 'convert': {
      const command = wslSetVersion2Command(distro)
      return [
        {
          id: 'copy',
          label: t('wslMove.offline.copyCommand', 'Copy {{command}}', { command }),
          run: () =>
            copyClipboardText({
              text: command,
              failureMessage: t('browser.grabToast.copyFailed', "Couldn't copy"),
              successMessage: t('wslMove.removalNotice.copied', 'Command copied')
            })
        },
        checkAgain
      ]
    }
    case 'notInstalled':
      return [checkAgain]
    case 'restart':
      return [
        {
          id: 'restart',
          label: t('wslMove.offline.restart', 'Restart Orca'),
          run: () => restartOrcaFromUi(t)
        }
      ]
    case 'move':
    case 'cannotMove':
      // Main moves projects only for its main window.
      if (isSecondaryAppWindow()) {
        return [{ id: 'mainWindow', label: moveBackLabel, disabled: movingBack, run: moveBack }]
      }
      return [
        {
          id: 'move',
          label: settingUp
            ? t('auto.components.sidebar.AddWslHostFormPanel.adding', 'Setting up…')
            : step === 'move'
              ? t('wslMove.offline.move', 'Move to {{distro}} host…', { distro })
              : wslMoveSeeWhyNotLabel(t),
          disabled: settingUp,
          run: () => moveWslBridgeDistro(distro, only())
        }
      ]
    case 'drivePath':
      return drive?.drivePath
        ? [
            {
              id: 'drive',
              label: t('wslMove.offline.openOnDrive', 'Open at {{drivePath}}…', {
                drivePath: drive.drivePath
              }),
              run: drive.onConvert
            }
          ]
        : []
    case 'noDrivePath':
    case 'none':
    case 'checking':
    case 'moving':
    case 'finishRemoval':
      return []
  }
}
