import React, { useState } from 'react'
import { useTranslate } from '@/i18n/use-translate'
import { Button } from '@/components/ui/button'
import { runWslWorktreeRepairClick } from './wsl-worktree-repair-feedback'

export type WslMoveNotMovingLine = {
  name: string
  why: string
  /** Set only for a refusal "Repair" can fix (wslMoveRefusalRepairable). */
  repairRepoId?: string
}

/** The move dialog's "Not moving" list; a repairable row offers Repair, on the user's click only. */
export function WslMoveNotMovingList({
  lines,
  onRepair
}: {
  lines: readonly WslMoveNotMovingLine[]
  onRepair?: (repoId: string) => Promise<void>
}): React.JSX.Element | null {
  const t = useTranslate()
  const [repairing, setRepairing] = useState<string | null>(null)
  if (lines.length === 0) {
    return null
  }
  const repair = (repoId: string): Promise<void> =>
    runWslWorktreeRepairClick(repoId, setRepairing, onRepair)
  return (
    <div className="space-y-1" data-testid="wsl-move-not-moving">
      <div className="text-xs font-medium text-muted-foreground">
        {t('wslMove.preview.notMoving', 'Not moving')}
      </div>
      <ul className="space-y-1 text-xs">
        {lines.map((entry) => (
          <li key={entry.name} className="text-muted-foreground">
            <span className="text-foreground">{entry.name}</span>
            {' — '}
            {entry.why}
            {entry.repairRepoId && onRepair ? (
              <Button
                type="button"
                variant="outline"
                size="xs"
                className="ml-2"
                disabled={repairing !== null}
                onClick={() => void repair(entry.repairRepoId!)}
              >
                {repairing === entry.repairRepoId
                  ? t('wslMove.repair.running', 'Repairing…')
                  : t('wslMove.repair.action', 'Repair')}
              </Button>
            ) : null}
          </li>
        ))}
      </ul>
    </div>
  )
}
