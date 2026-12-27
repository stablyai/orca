import { useTranslate } from '@/i18n/use-translate'
import { copyClipboardText } from '@/lib/clipboard/copy-clipboard-text'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { isWslHostsSettingOn } from '../../../../shared/remote-runtime/wsl-hosts/wsl-hosts-setting'
import { wslSetVersion2Command } from '../../../../shared/remote-runtime/wsl-hosts/wsl-host-failure-copy'
import type { WslBridgeOfflineProject } from './OfflineWslProject'
import type { WslBridgeOfflineNextStep } from './wsl-bridge-offline'
import { refreshWslBridgeDistroRegistry } from './wsl-bridge-distro-registry'
import { useWslBridgeHostSetupRunning } from './wsl-bridge-host-setup'
import { moveWslBridgeDistro } from './wsl-bridge-move-distro'
import { wslMoveSeeWhyNotLabel } from './wsl-move-scope-refusal-copy'

export type WslBridgeOfflineAction = {
  id: 'copy' | 'check' | 'move' | 'drive' | 'add' | 'settings'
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
  const settingOn = useAppStoreKey('settings', (settings) => isWslHostsSettingOn(settings))
  const settingUp = useWslBridgeHostSetupRunning(distro)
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
        {
          id: 'check',
          label: t('wslMove.removalNotice.checkAgain', 'Check again'),
          run: () => refreshWslBridgeDistroRegistry({ fresh: true })
        }
      ]
    }
    case 'move':
    case 'cannotMove':
      return [
        {
          id: 'move',
          label: settingUp
            ? t('auto.components.sidebar.AddWslHostFormPanel.adding', 'Setting up…')
            : step === 'cannotMove'
              ? wslMoveSeeWhyNotLabel(t)
              : settingOn
                ? t('wslMove.offline.move', 'Move to {{distro}} host…', { distro })
                : t(
                    'wslMove.offline.turnOnAndMove',
                    'Turn on WSL hosts and move to {{distro}} host…',
                    { distro }
                  ),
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
