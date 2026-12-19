import React from 'react'
import { useTranslate } from '@/i18n/use-translate'
import { useAppStore } from '@/store/index'
import type { ExecutionHostId } from '../../../../../../shared/execution-host/execution-host'
import type { ProjectGroup } from '../../../../../../shared/project/groups/project-group-types'
import { wslSetVersion2Command } from '../../../../../../shared/remote-runtime/wsl-hosts/wsl-host-failure-copy'
import { WslBridgeOfflineIndicator } from '@/components/wsl-move/WslBridgeOfflineIndicator'
import { wslBridgeOfflineFolderGroupRows } from '@/components/wsl-move/wsl-bridge-offline'
import { useWslBridgeOfflineDistro } from '@/components/wsl-move/use-wsl-bridge-offline-distro'

/**
 * A folder-backed project group's offline bridge state (slice 10): Move preselects the group's
 * bridge folder workspaces, Remove opens the group's own remove dialog. Nothing when online.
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
  const distro = useWslBridgeOfflineDistro(group && { ...group, path: group.parentPath })
  if (!group || !distro) {
    return null
  }
  return (
    <WslBridgeOfflineIndicator
      distro={distro}
      why={(step) =>
        step === 'convert'
          ? t(
              'wslMove.offline.folderWsl1',
              '{{distro}} uses WSL 1, which can’t run a Quibo host. Convert it with {{command}}, then move these folder workspaces to its host, or remove them from Quibo.',
              { distro, command: wslSetVersion2Command(distro) }
            )
          : step === 'turn-on'
            ? t(
                'wslMove.offline.folderTurnOnWhy',
                'Quibo no longer opens WSL folders from Windows. Turn on WSL hosts, then move these folder workspaces to the {{distro}} host to keep using them, or remove them from Quibo. Your files stay where they are.',
                { distro }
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
