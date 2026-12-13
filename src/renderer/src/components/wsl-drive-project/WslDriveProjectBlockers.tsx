import React, { useState } from 'react'
import { useTranslate } from '@/i18n/use-translate'
import { Button } from '@/components/ui/button'
import { runWslWorktreeRepairClick } from '../wsl-move/wsl-worktree-repair-feedback'
import type { WslDriveProjectBlocker } from '../../../../shared/wsl-move/wsl-drive-project-types'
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
  onRepair
}: {
  blockers: readonly WslDriveProjectBlocker[]
  onRepair: (repoId: string) => Promise<void>
}): React.JSX.Element {
  const t = useTranslate()
  const [repairing, setRepairing] = useState<string | null>(null)
  const repair = (repoId: string): Promise<void> =>
    runWslWorktreeRepairClick(repoId, setRepairing, onRepair)
  return (
    <div role="alert" className="space-y-1 text-xs text-muted-foreground wrap-anywhere">
      {blockers.map((blocker) => (
        <p key={`${blocker.kind}:${'repoId' in blocker ? blocker.repoId : ''}`}>
          {wslDriveProjectBlockerMessage(blocker, t)}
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
