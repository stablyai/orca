import { useTranslate } from '@/i18n/use-translate'
import {
  openWslHostsSetting,
  useWslHostServerFilesMissing
} from '@/runtime/hosts/wsl/use-wsl-hosts-enabled'
import { getWslHostServerFilesMissingLabel } from '@/runtime/hosts/wsl/wsl-host-row-status'
import { appStoreActions } from '@/store/actions'
import { wslSetVersion2Command } from '#shared/remote-runtime/wsl-hosts/wsl-host-failure-copy'
import { useWslBridgeDistroRegistryWatch } from '../wsl-bridge-distro-registry'
import {
  useWslBridgeOfflineActions,
  type WslBridgeOfflineAction
} from './wsl-bridge-offline-actions'
import { useWslBridgeWayBack } from './use-wsl-bridge-way-back'
import { useWslBridgeOfflineStep } from './use-wsl-bridge-offline-step'

type HostWayOut = {
  wayOutHint: string | null
  wayOutActions: WslBridgeOfflineAction[]
  /** How it opens from Windows again; null once only the restart is left, or the distro is gone. */
  wayBack: string | null
}

/**
 * How an offline workspace inside WSL opens on its distro's host: as a project of its own, since no
 * move takes it; else what has to happen first, or how it opens from Windows again.
 */
export function useOfflineWorkspaceHostWayOut(distro: string, path: string): HostWayOut {
  const t = useTranslate()
  useWslBridgeDistroRegistryWatch()
  const { step } = useWslBridgeOfflineStep({ distro, drive: null, why: () => '' })
  const wayBack = useWslBridgeWayBack()
  const serverFilesMissing = useWslHostServerFilesMissing()
  const stepActions = useWslBridgeOfflineActions(step, {
    distro,
    only: () => [],
    drive: null
  })
  const openSettings: WslBridgeOfflineAction = {
    id: 'settings',
    label: t('wslMove.offline.openSettings', 'Open WSL hosts settings'),
    run: openWslHostsSetting
  }
  if (step === 'restart') {
    return {
      wayOutHint: t(
        'wslMove.offline.workspaceRestart',
        'WSL hosts are off. Restart Orca to open this workspace from Windows again. Your files stay where they are.'
      ),
      wayOutActions: stepActions,
      wayBack: null
    }
  }
  // The strip's own line says it; no host setting brings the distro back.
  if (step === 'notInstalled') {
    return { wayOutHint: null, wayOutActions: stepActions, wayBack: null }
  }
  // No host can run here; the Add dialog would try this computer instead.
  if (serverFilesMissing) {
    return {
      wayOutHint: getWslHostServerFilesMissingLabel(t),
      wayOutActions: [openSettings],
      wayBack
    }
  }
  if (step === 'convert') {
    return {
      wayOutHint: t(
        'wslMove.offline.workspaceWsl1',
        '{{distro}} uses WSL 1, which can’t run an Orca host. Convert it with {{command}}, and you can add this folder on its host. Its tabs and chats stay with this entry.',
        { distro, command: wslSetVersion2Command(distro) }
      ),
      wayOutActions: stepActions,
      wayBack
    }
  }
  // The Add dialog can't connect a host whose Remove didn't finish.
  if (step === 'finishRemoval') {
    return {
      wayOutHint: t(
        'wslMove.offline.workspaceFinishRemoval',
        'Orca couldn’t finish removing the {{distro}} host. Remove it again in WSL hosts settings, and you can add this folder on it. Its tabs and chats stay with this entry.',
        { distro }
      ),
      wayOutActions: [openSettings],
      wayBack
    }
  }
  if (step !== 'move') {
    return { wayOutHint: null, wayOutActions: [], wayBack }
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
    ],
    wayBack
  }
}
