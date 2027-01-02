import React, { useState } from 'react'
import { useTranslate } from '@/i18n/use-translate'
import { Button } from '@/components/ui/button'
import { runWslWorktreeRepairClick } from '../wsl-move/move-dialog/wsl-worktree-repair-feedback'
import type { WslDriveProjectBlocker } from '#shared/wsl-move/wsl-drive-project-types'
import { wslDriveProjectBlockerMessage } from './wsl-drive-project-copy'

/** Blockers "Repair" can fix: Git for Windows can rewrite links WSL Git wrote on a drive. */
export function wslDriveProjectBlockerRepairable(
  blocker: WslDriveProjectBlocker
): blocker is Extract<WslDriveProjectBlocker, { kind: 'wsl-authored-worktrees' }> {
  return blocker.kind === 'wsl-authored-worktrees'
}

/** Why a C:\ project can't switch to Git for Windows yet; Repair runs on the user's click only. */
export function WslDriveProjectBlockers({
  blockers,
  onRepair,
  afterConversion = false,
  isOnWindows = false
}: {
  blockers: readonly WslDriveProjectBlocker[]
  onRepair: (repoId: string) => Promise<void>
  /** The project already runs Git for Windows, so "keep it on WSL Git" is no way out. */
  afterConversion?: boolean
  /** The project has left WSL, maybe because its distro is gone. */
  isOnWindows?: boolean
}): React.JSX.Element {
  const t = useTranslate()
  const [repairing, setRepairing] = useState<string | null>(null)
  const repair = (repoId: string): Promise<void> =>
    runWslWorktreeRepairClick(repoId, setRepairing, onRepair)
  return (
    <div role="alert" className="space-y-1 text-xs text-muted-foreground wrap-anywhere">
      {blockers.map((blocker) => (
        <p key={`${blocker.kind}:${'repoId' in blocker ? blocker.repoId : ''}`}>
          {isOnWindows && wslDriveProjectBlockerRepairable(blocker)
            ? t(
                'wslDriveProject.wslWorktreesOnWindows',
                'Git for Windows can’t read these workspaces, which WSL Git linked: {{paths}}. Choose Repair to point them at Windows paths. If you still use Git in WSL, it keeps working in those on the same drive as the project, but not in those on another drive. Its own worktree cleanup may prune them afterwards.',
                { paths: blocker.paths.join(', ') }
              )
            : afterConversion && wslDriveProjectBlockerRepairable(blocker)
              ? t(
                  'wslDriveProject.convertedWslWorktrees',
                  'Git for Windows can’t read these workspaces, which WSL Git linked: {{paths}}. Choose Repair to point them at Windows paths: ones on the same drive as the project keep working with git in WSL terminals, and ones on another drive then work only with Git for Windows. WSL Git’s own worktree cleanup may prune them afterwards. Or remove one with git worktree remove in a WSL terminal.',
                  { paths: blocker.paths.join(', ') }
                )
              : wslDriveProjectBlockerMessage(blocker, t)}
          {wslDriveProjectBlockerRepairable(blocker) ? (
            <Button
              type="button"
              variant="outline"
              size="xs"
              className="ml-2"
              disabled={repairing !== null}
              onClick={() => void repair(blocker.repoId)}
            >
              {repairing === blocker.repoId
                ? t('wslMove.repair.running', 'Repairing…')
                : t('wslMove.repair.action', 'Repair')}
            </Button>
          ) : null}
        </p>
      ))}
    </div>
  )
}
