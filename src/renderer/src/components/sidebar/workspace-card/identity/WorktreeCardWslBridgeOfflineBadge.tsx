import { Unplug } from 'lucide-react'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useTranslate } from '@/i18n/use-translate'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { parseWorkspaceKey } from '#shared/workspace/identity/workspace-scope'
import type { Repo } from '#shared/repository/repo-types'
import type { Worktree } from '#shared/worktree/types'
import {
  OfflineWslFolderWorkspace,
  OfflineWslRepo
} from '@/components/wsl-move/distro-offline/OfflineWslProject'
import { WslBridgeOfflineIndicator } from '@/components/wsl-move/distro-offline/WslBridgeOfflineIndicator'
import { useLocalFolderWorkspace } from '@/components/wsl-move/distro-offline/use-local-folder-workspace'
import { useOfflineWorkspaceWayOut } from '@/components/wsl-drive-project/use-offline-workspace-way-out'
import { useWslBridgeOfflineWorkspaceDistro } from '@/components/wsl-move/distro-offline/use-wsl-bridge-offline-distro'

/**
 * Title-row mark while the bridge is offline: the project's own mark and menu where no project
 * header above shows it, and a Windows-drive project's workspace inside WSL.
 */
export function WorktreeCardWslBridgeOfflineBadge({
  repo,
  worktree,
  markInHeader
}: {
  repo: Repo | null | undefined
  worktree: Pick<Worktree, 'id' | 'path'>
  /** The card's project header shows the project's mark. */
  markInHeader: boolean
}): React.JSX.Element | null {
  const offline = useAppStoreKey('wslBridgeOffline')
  if (!offline) {
    return null
  }
  if (repo) {
    const driveProjectMark = <DriveProjectWorkspaceMark repo={repo} path={worktree.path} />
    return markInHeader ? (
      driveProjectMark
    ) : (
      <OfflineWslRepo repo={repo} fallback={driveProjectMark}>
        {(project) => <WslBridgeOfflineIndicator {...project} />}
      </OfflineWslRepo>
    )
  }
  const scope = markInHeader ? null : parseWorkspaceKey(worktree.id)
  return scope?.type === 'folder' ? (
    <FolderWorkspaceMark folderWorkspaceId={scope.folderWorkspaceId} />
  ) : null
}

function FolderWorkspaceMark({
  folderWorkspaceId
}: {
  folderWorkspaceId: string
}): React.JSX.Element | null {
  const folder = useLocalFolderWorkspace(folderWorkspaceId)
  return folder ? (
    <OfflineWslFolderWorkspace folder={folder}>
      {(project) => <WslBridgeOfflineIndicator {...project} />}
    </OfflineWslFolderWorkspace>
  ) : null
}

function DriveProjectWorkspaceMark({
  repo,
  path
}: {
  repo: Repo
  path: string
}): React.JSX.Element | null {
  const distro = useWslBridgeOfflineWorkspaceDistro(repo, path)
  return distro ? <OfflineWorkspaceMark repo={repo} distro={distro} /> : null
}

function OfflineWorkspaceMark({ repo, distro }: { repo: Repo; distro: string }): React.JSX.Element {
  const t = useTranslate()
  const { why } = useOfflineWorkspaceWayOut(repo, distro)
  const title = t('wslMove.offline.workspaceTitle', 'Offline: inside {{distro}}', { distro })
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <span
          role="img"
          aria-label={title}
          tabIndex={0}
          data-worktree-card-wsl-offline-indicator=""
          className="inline-flex size-4 shrink-0 items-center justify-center rounded-sm text-muted-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          <Unplug className="size-3.5" aria-hidden="true" />
        </span>
      </TooltipTrigger>
      <TooltipContent side="right" sideOffset={8} className="max-w-72">
        <div className="space-y-1">
          <div className="font-medium">{title}</div>
          <div className="text-muted-foreground">{why}</div>
        </div>
      </TooltipContent>
    </Tooltip>
  )
}
