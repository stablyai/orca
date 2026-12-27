import React, { useState } from 'react'
import { useTranslate } from '@/i18n/use-translate'
import { Button } from '@/components/ui/button'
import type { WslMoveLeftOutProject } from './wsl-move-left-out-project'
import { WslMoveLeftOutProjectActions } from './WslMoveLeftOutProjectActions'
import { WslMoveOutsideFolderList } from './WslMoveOutsideFolderList'
import type { WslMoveOutsideFolders } from '../../../../shared/wsl-move/wsl-move-repo-folders'
import { runWslWorktreeRepairClick } from './wsl-worktree-repair-feedback'

export type WslMoveNotMovingLine = {
  name: string
  why: string
  /** The saved state that can't move, one line each. */
  details?: readonly string[]
  /** The folders outside the distro that keep it here. */
  outside?: WslMoveOutsideFolders & { repoId: string }
  /** Set only for a refusal "Repair" can fix (wslMoveRefusalRepairable). */
  repairRepoId?: string
  /** Set when the user can give the project a place of its own on the host. */
  leftOut?: WslMoveLeftOutProject
}

/**
 * The move dialog's "Not moving" list. A repairable row offers Repair, which asks first: the
 * repaired links stop working for Git for Windows here until the project has moved.
 */
export function WslMoveNotMovingList({
  lines,
  distro,
  onRepair
}: {
  lines: readonly WslMoveNotMovingLine[]
  distro: string
  onRepair?: (repoId: string) => Promise<void>
}): React.JSX.Element | null {
  const t = useTranslate()
  const [repairing, setRepairing] = useState<string | null>(null)
  const [confirming, setConfirming] = useState<string | null>(null)
  if (lines.length === 0) {
    return null
  }
  const repair = (repoId: string): Promise<void> => {
    setConfirming(null)
    return runWslWorktreeRepairClick(repoId, setRepairing, onRepair)
  }
  return (
    <div className="space-y-1" data-testid="wsl-move-not-moving">
      <div className="text-xs font-medium text-muted-foreground">
        {t('wslMove.preview.notMoving', 'Not moving')}
      </div>
      <ul className="space-y-1 text-xs">
        {lines.map((entry) => (
          <li
            key={entry.leftOut ? `${entry.leftOut.kind}:${entry.leftOut.id}` : entry.name}
            className="text-muted-foreground wrap-anywhere"
          >
            <span className="text-foreground">{entry.name}</span>
            {' — '}
            {entry.why}
            {entry.details ? (
              <ul className="list-disc space-y-0.5 pl-5 wrap-anywhere">
                {entry.details.map((detail) => (
                  <li key={detail}>{detail}</li>
                ))}
              </ul>
            ) : null}
            {entry.outside ? (
              <WslMoveOutsideFolderList outside={entry.outside} distro={distro} />
            ) : null}
            {entry.repairRepoId && onRepair && confirming !== entry.repairRepoId ? (
              <Button
                type="button"
                variant="outline"
                size="xs"
                className="ml-2"
                disabled={repairing !== null}
                onClick={() => setConfirming(entry.repairRepoId ?? null)}
              >
                {repairing === entry.repairRepoId
                  ? t('wslMove.repair.running', 'Repairing…')
                  : t('wslMove.repair.action', 'Repair')}
              </Button>
            ) : null}
            {entry.repairRepoId && onRepair && confirming === entry.repairRepoId ? (
              <div className="mt-1 space-y-1.5 rounded-md border border-border p-2" role="alert">
                <p className="text-foreground">
                  {t(
                    'wslMove.repair.confirm',
                    'Repair points these worktrees at Linux paths now, before the move. Until this project moves to the {{distro}} host, Git for Windows and Orca on this computer can’t use them, and Git for Windows may later prune their records. Nothing is deleted now.',
                    { distro }
                  )}
                </p>
                <div className="flex gap-2">
                  <Button type="button" size="xs" onClick={() => void repair(entry.repairRepoId!)}>
                    {t('wslMove.repair.confirmAction', 'Repair for the move')}
                  </Button>
                  <Button
                    type="button"
                    variant="ghost"
                    size="xs"
                    onClick={() => setConfirming(null)}
                  >
                    {t('wslMove.cancel', 'Cancel')}
                  </Button>
                </div>
              </div>
            ) : null}
            {entry.leftOut ? (
              <WslMoveLeftOutProjectActions
                project={entry.leftOut}
                name={entry.name}
                distro={distro}
              />
            ) : null}
          </li>
        ))}
      </ul>
    </div>
  )
}
