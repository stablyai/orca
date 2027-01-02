import React, { useEffect, useState } from 'react'
import { toast } from 'sonner'
import { useTranslate } from '@/i18n/use-translate'
import type { WslDriveProjectBlocker } from '#shared/wsl-move/wsl-drive-project-types'
import { repairWslDriveWorktrees } from './repair-wsl-drive-worktrees'
import { WslDriveProjectBlockers } from './WslDriveProjectBlockers'
import { readWslLinkedWorktrees } from './use-wsl-linked-worktrees'
import { looksInDistro, withoutWorktrees } from './wsl-worktrees-in-distro'

/** Repair for worktrees on a drive that a project now running on Windows still has from WSL Git. */
export function WslDriveLinksOnWindows({
  projectId
}: {
  projectId: string
}): React.JSX.Element | null {
  const t = useTranslate()
  const [linked, setLinked] = useState<WslDriveProjectBlocker[]>([])
  useEffect(() => {
    let current = true
    readWslLinkedWorktrees(projectId).then(
      (blockers) => (current ? setLinked(blockers) : undefined),
      () => undefined
    )
    return () => {
      current = false
    }
  }, [projectId])
  const repair = async (repoId: string): Promise<void> => {
    if (!(await repairWslDriveWorktrees({ projectId, repoId, target: 'windows' }, t, true))) {
      return
    }
    try {
      setLinked(await readWslLinkedWorktrees(projectId))
    } catch {
      toast.error(t('wslDriveProject.checkFailed', 'Orca could not check this project.'))
    }
  }
  const blockers = withoutWorktrees(linked, looksInDistro(projectId))
  return blockers.length > 0 ? (
    <WslDriveProjectBlockers blockers={blockers} onRepair={repair} isOnWindows />
  ) : null
}
