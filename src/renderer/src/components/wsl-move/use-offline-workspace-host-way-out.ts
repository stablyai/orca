import { useTranslate } from '@/i18n/use-translate'
import { appStoreActions } from '@/store/actions'
import { wslSetVersion2Command } from '#shared/remote-runtime/wsl-hosts/wsl-host-failure-copy'
import { useWslBridgeDistroRegistryWatch } from './wsl-bridge-distro-registry'
import {
  useWslBridgeOfflineActions,
  type WslBridgeOfflineAction
} from './wsl-bridge-offline-actions'
import { useWslBridgeOfflineStep } from './use-wsl-bridge-offline-step'

type HostWayOut = { wayOutHint: string | null; wayOutActions: WslBridgeOfflineAction[] }

/**
 * How an offline workspace inside WSL opens on its distro's host: as a project of its own, since no
 * move takes it. On WSL 1, the conversion that comes first; with hosts off, the restart.
 */
export function useOfflineWorkspaceHostWayOut(distro: string, path: string): HostWayOut {
  const t = useTranslate()
  useWslBridgeDistroRegistryWatch()
  const { step } = useWslBridgeOfflineStep({ distro, drive: null, why: () => '' })
  const stepActions = useWslBridgeOfflineActions(step, {
    distro,
    only: () => [],
    drive: null
  })
  if (step === 'convert') {
    return {
      wayOutHint: t(
        'wslMove.offline.workspaceWsl1',
        '{{distro}} uses WSL 1, which can’t run an Orca host. Convert it with {{command}}, and you can add this folder on its host. Its tabs and chats stay with this entry.',
        { distro, command: wslSetVersion2Command(distro) }
      ),
      wayOutActions: stepActions
    }
  }
  if (step === 'restart') {
    return {
      wayOutHint: t(
        'wslMove.offline.workspaceRestart',
        'WSL hosts are off. Restart Orca to open this workspace from Windows again. Your files stay where they are.'
      ),
      wayOutActions: stepActions
    }
  }
  // Connecting a host whose Remove didn't finish keeps it, so that is no reason to wait.
  if (step !== 'move' && step !== 'finishRemoval') {
    return { wayOutHint: null, wayOutActions: [] }
  }
  return {
    wayOutHint: t(
      'wslMove.offline.workspaceAddOnHost',
      'You can also add this folder on the {{distro}} host. Its tabs and chats stay with this entry.',
      { distro }
    ),
    wayOutActions: [
      {
        id: 'add',
        label: t('wslMove.offline.addOnHost', 'Add on {{distro}} host…', { distro }),
        run: () => appStoreActions.openModal('add-repo', { droppedLocalPath: path })
      }
    ]
  }
}
