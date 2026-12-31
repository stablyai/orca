import React from 'react'
import { useTranslate } from '@/i18n/use-translate'
import { Button } from '@/components/ui/button'
import type { WslDriveProjectBlocker } from '#shared/wsl-move/wsl-drive-project-types'
import { wslDriveProjectBlockerMessage } from './wsl-drive-project-copy'

/** Why Orca can't say yet which workspaces are inside WSL, and what the user can do about it. */
export function WslDriveLinksUnknown({
  blockers,
  isChecking,
  onCheckAgain
}: {
  /** Null when the look itself failed. */
  blockers: readonly WslDriveProjectBlocker[] | null
  isChecking: boolean
  onCheckAgain: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const lines = blockers?.map((blocker) => {
    switch (blocker.kind) {
      case 'worktree-folder-in-distro':
        return t(
          'wslDriveWorktreeMove.unknown.folder',
          'New workspaces for this project are set to go inside WSL. First choose a folder on a Windows drive under “Worktree location”.'
        )
      case 'windows-git-missing':
        return t(
          'wslDriveWorktreeMove.unknown.gitMissing',
          'Git for Windows is not installed. Install it from git-scm.com, then check again.'
        )
      case 'worktree-links-unreadable':
        return t(
          'wslDriveWorktreeMove.unknown.recordsUnreadable',
          'Orca couldn’t read this repository’s worktree records at {{path}}. Make sure the folder is reachable, then check again.',
          { path: blocker.path }
        )
      case 'not-windows-drive':
      case 'not-wsl-runtime':
      case 'runtime-needs-repair':
      case 'wsl-authored-worktrees':
        return wslDriveProjectBlockerMessage(blocker, t)
    }
  }) ?? [
    t(
      'wslDriveWorktreeMove.unknown.failed',
      'Orca couldn’t check whether this project has workspaces inside WSL.'
    )
  ]
  return (
    <div role="alert" className="space-y-2 text-xs text-muted-foreground wrap-anywhere">
      {[...new Set(lines)].map((line) => (
        <p key={line}>{line}</p>
      ))}
      <Button
        type="button"
        variant="outline"
        size="sm"
        disabled={isChecking}
        onClick={onCheckAgain}
      >
        {t('wslDriveWorktreeMove.card.checkAgain', 'Check again')}
      </Button>
    </div>
  )
}
