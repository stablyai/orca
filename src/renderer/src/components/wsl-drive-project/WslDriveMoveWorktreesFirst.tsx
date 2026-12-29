import React from 'react'
import { useTranslate } from '@/i18n/use-translate'
import { Button } from '@/components/ui/button'
import { useWslHostsMovesPaused } from '../../runtime/hosts/wsl/use-wsl-hosts-enabled'
import { openProjectRuntimeSettings, type WorktreesInDistro } from './wsl-worktrees-in-distro'

/** Sends the sidebar card's user to the move, which project settings offer. */
export function WslDriveMoveWorktreesFirst({
  distro,
  repoId,
  paths
}: WorktreesInDistro & { distro: string }): React.JSX.Element {
  const t = useTranslate()
  if (useWslHostsMovesPaused()) {
    return (
      <p role="alert" className="text-xs text-muted-foreground wrap-anywhere">
        {t(
          'wslDriveRuntimeAsk.project.movePaused',
          'These workspaces are inside {{distro}} and have to move to Windows first. Moving workspaces out of WSL is paused for now: {{paths}}',
          { distro, paths: paths.join(', ') }
        )}
      </p>
    )
  }
  return (
    <div role="alert" className="space-y-1.5 text-xs text-muted-foreground wrap-anywhere">
      <p>
        {t(
          'wslDriveRuntimeAsk.project.moveFirst',
          'These workspaces are inside {{distro}}. Move them to Windows in the project’s settings first: {{paths}}',
          { distro, paths: paths.join(', ') }
        )}
      </p>
      <Button
        type="button"
        variant="outline"
        size="xs"
        onClick={() => openProjectRuntimeSettings(repoId)}
      >
        {t('wslDriveRuntimeAsk.project.openSettings', 'Open project settings')}
      </Button>
    </div>
  )
}
