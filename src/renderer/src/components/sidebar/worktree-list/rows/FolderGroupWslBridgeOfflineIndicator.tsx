import React from 'react'
import { useTranslate } from '@/i18n/use-translate'
import { useAppStore } from '@/store/index'
import type { ExecutionHostId } from '../../../../../../shared/execution-host/execution-host'
import type { ProjectGroup } from '../../../../../../shared/project/groups/project-group-types'
import { wslSetVersion2Command } from '../../../../../../shared/remote-runtime/wsl-hosts/wsl-host-failure-copy'
import { WslBridgeOfflineIndicator } from '@/components/wsl-move/WslBridgeOfflineIndicator'
import {
  wslBridgeOfflineDrivePath,
  wslBridgeOfflineFolderGroupDriveRows,
  wslBridgeOfflineFolderGroupRows
} from '@/components/wsl-move/wsl-bridge-offline'
import { useWslBridgeOfflineSubject } from '@/components/wsl-move/use-wsl-bridge-offline-distro'
import { appStoreActions } from '@/store/actions'

/**
 * A folder-backed project group's offline bridge state (slice 10): Move preselects the group's
 * bridge folder workspaces (on a Windows drive seen through WSL, they open at their drive paths
 * instead), Remove opens the group's own remove dialog. Nothing when online.
 */
export function FolderGroupWslBridgeOfflineIndicator({
  group,
  label,
  hostId,
  onDelete
}: {
  group: ProjectGroup | null
  label: string
  hostId?: ExecutionHostId
  onDelete: (groupId: string, groupName: string, hostId?: ExecutionHostId) => void
}): React.JSX.Element | null {
  const t = useTranslate()
  const offline = useWslBridgeOfflineSubject(group && { ...group, path: group.parentPath })
  if (!group || !offline) {
    return null
  }
  const { distro } = offline
  const drivePath = offline.drive ? wslBridgeOfflineDrivePath(group.parentPath) : null
  return (
    <WslBridgeOfflineIndicator
      distro={distro}
      drive={
        offline.drive
          ? {
              drivePath,
              onConvert: () =>
                appStoreActions.openModal('wsl-drive-unc-convert', {
                  distro,
                  drivePath,
                  ...wslBridgeOfflineFolderGroupDriveRows(useAppStore.getState(), group, distro),
                  onRemove: () => onDelete(group.id, label, hostId)
                })
            }
          : null
      }
      why={(step) =>
        step === 'drivePath'
          ? t(
              'wslMove.offline.folderDriveWhy',
              'Quibo no longer opens Windows-drive folders through WSL. Open these folder workspaces at {{drivePath}} to keep using them, or remove them from Quibo. Your files stay where they are.',
              { drivePath: drivePath ?? '' }
            )
          : step === 'noDrivePath'
            ? t(
                'wslMove.offline.folderDriveNoPathWhy',
                'Quibo no longer opens Windows-drive folders through WSL, and these have no Windows drive path Quibo can open. You can remove these folder workspaces from Quibo. Your files stay where they are.'
              )
            : offline.drive && step === 'none'
              ? t(
                  'wslMove.offline.folderDrivePausedWhy',
                  'Quibo no longer opens Windows-drive folders through WSL, and opening them at their drive path is paused for now. You can remove these folder workspaces from Quibo. Your files stay where they are.'
                )
              : step === 'convert'
                ? t(
                    'wslMove.offline.folderWsl1',
                    '{{distro}} uses WSL 1, which can’t run a Quibo host. Convert it with {{command}}, then move these folder workspaces to its host, or remove them from Quibo.',
                    { distro, command: wslSetVersion2Command(distro) }
                  )
                : step === 'restart'
                  ? t(
                      'wslMove.offline.folderRestartWhy',
                      'WSL hosts are off. Restart Quibo to open these folder workspaces from Windows again, or remove them from Quibo. Your files stay where they are.'
                    )
                  : step === 'none'
                    ? t(
                        'wslMove.offline.folderPausedWhy',
                        'Quibo no longer opens WSL folders from Windows, and moves to WSL hosts are paused for now. You can remove these folder workspaces from Quibo. Your files stay where they are.'
                      )
                    : t(
                        'wslMove.offline.folderWhy',
                        'Quibo no longer opens WSL folders from Windows. Move these folder workspaces to the {{distro}} host to keep using them, or remove them from Quibo. Your files stay where they are.',
                        { distro }
                      )
      }
      only={() => wslBridgeOfflineFolderGroupRows(useAppStore.getState(), group, distro)}
      onRemove={() => onDelete(group.id, label, hostId)}
    />
  )
}
