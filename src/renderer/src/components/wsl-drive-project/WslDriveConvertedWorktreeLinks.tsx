import React, { useEffect, useState } from 'react'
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

/**
 * A project already on Git for Windows can still hold worktrees WSL Git linked (one D1c left, or
 * one made later in a WSL terminal), which Git for Windows can't follow. Checked once per opening:
 * Windows Git and drive files only, never a distro share.
 */
export function WslDriveConvertedWorktreeLinks({
  projectId
}: {
  projectId: string
}): React.JSX.Element | null {
  const t = useTranslate()
  const [blockers, setBlockers] = useState<WslDriveProjectBlocker[]>([])
  // Bumped after a Repair, the only re-check.
  const [checks, setChecks] = useState(0)
  useEffect(() => {
    let current = true
    setBlockers([])
    window.api.wslDriveProject.preview(projectId, 'windows').then(
      (preview) => {
        if (current) {
          setBlockers(preview.blockers.filter(wslDriveProjectBlockerRepairable))
        }
      },
      () => undefined
    )
    return () => {
      current = false
    }
  }, [projectId, checks])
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
      if (reportWslWorktreeRepair(result, t)) {
        setChecks((count) => count + 1)
      }
    } catch {
      reportWslWorktreeRepairThrew(t)
    }
  }
  return <WslDriveProjectBlockers blockers={blockers} onRepair={repairWorktrees} afterConversion />
}
