import { Unplug } from 'lucide-react'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useTranslate } from '@/i18n/use-translate'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import {
  selectWslBridgeOfflineLocalPath,
  selectWslBridgeOfflineWorkspaceDistro,
  type WslBridgeOfflineOwner
} from '@/components/wsl-move/wsl-bridge-offline'
import {
  useWslMappedDriveShare,
  wslMappedDriveLetterOf
} from '@/components/wsl-move/wsl-mapped-drive-share-store'

/** Title-row mark for a Windows-drive project's workspace inside WSL while the bridge is offline. */
export function WorktreeCardWslBridgeOfflineBadge({
  repo,
  path
}: {
  repo: WslBridgeOfflineOwner | null | undefined
  path: string
}): React.JSX.Element | null {
  const t = useTranslate()
  // Only a local project asks for its drive letters' shares, only while the bridge is offline.
  const projectPath = useAppStoreKey('wslBridgeOffline', (wslBridgeOffline) =>
    repo ? selectWslBridgeOfflineLocalPath({ wslBridgeOffline }, repo) : null
  )
  const ownerShare = useWslMappedDriveShare(projectPath)
  const sameDrive =
    projectPath && wslMappedDriveLetterOf(projectPath) === wslMappedDriveLetterOf(path)
  const distinctShare = useWslMappedDriveShare(projectPath && !sameDrive ? path : null)
  const workspaceShare = sameDrive ? ownerShare : distinctShare
  const distro =
    repo && projectPath
      ? selectWslBridgeOfflineWorkspaceDistro({ wslBridgeOffline: true }, repo, path, {
          owner: ownerShare,
          workspace: workspaceShare
        })
      : null
  if (!distro) {
    return null
  }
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
          <div className="text-muted-foreground">
            {t(
              'wslMove.offline.workspaceWhy',
              'Quibo no longer opens folders inside WSL from Windows. Remove it from Quibo (its files stay in WSL), or open it from a WSL terminal.'
            )}
          </div>
        </div>
      </TooltipContent>
    </Tooltip>
  )
}
