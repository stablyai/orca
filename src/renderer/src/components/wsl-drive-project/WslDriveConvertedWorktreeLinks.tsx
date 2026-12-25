import React, { useEffect, useState } from 'react'
import { toast } from 'sonner'
import { useTranslate } from '@/i18n/use-translate'
import type { WslDriveProjectBlocker } from '../../../../shared/wsl-move/wsl-drive-project-types'
import {
  WslDriveProjectBlockers,
  wslDriveProjectBlockerRepairable
} from './WslDriveProjectBlockers'
import {
  reportWslWorktreeRepair,
  reportWslWorktreeRepairThrew
} from '../wsl-move/wsl-worktree-repair-feedback'

async function checkConvertedWorktreeLinks(projectId: string): Promise<WslDriveProjectBlocker[]> {
  const preview = await window.api.wslDriveProject.preview(projectId, 'windows')
  return preview.blockers.filter(wslDriveProjectBlockerRepairable)
}

/**
 * A project already on Git for Windows can still hold worktrees WSL Git linked (one the conversion left, or
 * one made later in a WSL terminal), which Git for Windows can't follow. Checked once per opening
 * and after a Repair; key it by project. Windows Git and drive files only, never a distro share.
 */
export function WslDriveConvertedWorktreeLinks({
  projectId
}: {
  projectId: string
}): React.JSX.Element | null {
  const t = useTranslate()
  const [blockers, setBlockers] = useState<WslDriveProjectBlocker[]>([])
  useEffect(() => {
    let current = true
    checkConvertedWorktreeLinks(projectId).then(
      (found) => {
        if (current) {
          setBlockers(found)
        }
      },
      () => undefined
    )
    return () => {
      current = false
    }
  }, [projectId])
  if (blockers.length === 0) {
    return null
  }
  const repairWorktrees = async (repoId: string): Promise<void> => {
    try {
      const result = await window.api.wslDriveProject.repairWorktrees({
        projectId,
        repoId,
        target: 'windows'
      })
      if (!reportWslWorktreeRepair(result, t)) {
        return
      }
    } catch {
      reportWslWorktreeRepairThrew(t)
      return
    }
    try {
      setBlockers(await checkConvertedWorktreeLinks(projectId))
    } catch {
      // The old list stays: an empty one would read as nothing left to repair.
      toast.error(t('wslDriveProject.checkFailed', 'Orca could not check this project.'))
    }
  }
  return <WslDriveProjectBlockers blockers={blockers} onRepair={repairWorktrees} afterConversion />
}
