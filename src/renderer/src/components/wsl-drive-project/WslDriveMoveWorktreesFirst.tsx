import React from 'react'
import { useTranslate } from '@/i18n/use-translate'
import { Button } from '@/components/ui/button'
import { openProjectRuntimeSettings, type WorktreesInDistro } from './wsl-worktrees-in-distro'

/** Sends the sidebar card's user to the move, which project settings offer. */
export function WslDriveMoveWorktreesFirst({
  distro,
  repoId,
  paths
}: WorktreesInDistro & { distro: string }): React.JSX.Element {
  const t = useTranslate()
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
