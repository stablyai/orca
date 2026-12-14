import React from 'react'
import { useTranslate } from '@/i18n/use-translate'
import { useAppStore } from '@/store/index'
import type { ExecutionHostId } from '../../../../../../shared/execution-host/execution-host'
import type { ProjectGroup } from '../../../../../../shared/project/groups/project-group-types'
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
      why={t(
        'wslMove.offline.folderWhy',
        'Orca no longer opens WSL folders from Windows. Move these folder workspaces to the {{distro}} host to keep using them, or remove them from Orca. Your files stay where they are.',
        { distro }
      )}
      turnOnWhy={t(
        'wslMove.offline.folderTurnOnWhy',
        'Orca no longer opens WSL folders from Windows. Turn on WSL hosts, then move these folder workspaces to the {{distro}} host to keep using them, or remove them from Orca. Your files stay where they are.',
        { distro }
      )}
      only={() => wslBridgeOfflineFolderGroupRows(useAppStore.getState(), group, distro)}
      onRemove={() => onDelete(group.id, label, hostId)}
    />
  )
}
