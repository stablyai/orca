import React, { useEffect, useEffectEvent, useState } from 'react'
import { toast } from 'sonner'
import { useTranslate } from '@/i18n/use-translate'
import type { WslDriveProjectBlocker } from '#shared/wsl-move/wsl-drive-project-types'
import {
  reportWslWorktreeRepair,
  reportWslWorktreeRepairThrew
} from '../wsl-move/wsl-worktree-repair-feedback'
import {
  WslDriveProjectBlockers,
  wslDriveProjectBlockerRepairable
} from './WslDriveProjectBlockers'
import { WslDriveWorktreeMoveCard } from './WslDriveWorktreeMoveCard'
import { WslDriveWorktreesInDistro } from './WslDriveWorktreesInDistro'
import { checkWslDriveProject, type WslDriveProjectCheck } from './wsl-drive-project-check'
import { looksInDistro, withoutWorktrees, worktreesInDistro } from './wsl-worktrees-in-distro'

/** The project's worktrees WSL Git linked. Windows Git and drive files only, never a distro share. */
export async function readWslLinkedWorktrees(projectId: string): Promise<WslDriveProjectBlocker[]> {
  const preview = await window.api.wslDriveProject.preview(projectId, 'windows')
  return preview.blockers.filter(wslDriveProjectBlockerRepairable)
}

/**
 * Worktrees Git for Windows can't follow: Repair for those on a drive, and after it the move for those
 * in the distro. Links are read once per opening; the distro only after a click. Key it by project.
 */
export function WslDriveLinkedWorktrees({
  projectId,
  distro,
  isDistroMissing,
  runsWindowsGit,
  onMoveResultCleared
}: {
  projectId: string
  distro: string
  isDistroMissing: boolean
  /** Otherwise only a project with worktrees in the distro shows anything. */
  runsWindowsGit: boolean
  onMoveResultCleared: () => void
}): React.JSX.Element | null {
  const t = useTranslate()
  const [linked, setLinked] = useState<WslDriveProjectBlocker[]>([])
  const [found, setFound] = useState<WslDriveProjectCheck | null>(null)
  const [isChecking, setIsChecking] = useState(false)
  useEffect(() => {
    let current = true
    readWslLinkedWorktrees(projectId).then(
      (blockers) => {
        if (current) {
          setLinked(blockers)
        }
      },
      () => undefined
    )
    return () => {
      current = false
    }
  }, [projectId])
  const check = async ({ startDistro }: { startDistro: boolean }): Promise<void> => {
    setIsChecking(true)
    try {
      setFound(await checkWslDriveProject(projectId, startDistro, 'windows'))
    } catch {
      toast.error(t('wslDriveProject.checkFailed', 'Orca could not check this project.'))
    }
    setIsChecking(false)
  }
  const repair = async (repoId: string): Promise<void> => {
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
    if (found) {
      await check({ startDistro: false })
      return
    }
    try {
      setLinked(await readWslLinkedWorktrees(projectId))
    } catch {
      // The old list stays: an empty one would read as nothing left to repair.
      toast.error(t('wslDriveProject.checkFailed', 'Orca could not check this project.'))
    }
  }
  const inDistro = worktreesInDistro(linked)
  if (!runsWindowsGit && !inDistro) {
    return null
  }
  const blockers = found ? found.otherBlockers : withoutWorktrees(linked, looksInDistro)
  if (blockers.some(wslDriveProjectBlockerRepairable)) {
    return (
      <WslDriveProjectBlockers
        blockers={blockers}
        onRepair={repair}
        afterConversion={runsWindowsGit}
      />
    )
  }
  if (!found || isDistroMissing) {
    return inDistro ? (
      <WslDriveWorktreesInDistro
        distro={distro}
        paths={inDistro.paths}
        isDistroMissing={isDistroMissing}
        isChecking={isChecking}
        onCheck={() => void check({ startDistro: false })}
      />
    ) : null
  }
  return (
    <div className="space-y-2">
      {blockers.length > 0 ? (
        <WslDriveProjectBlockers blockers={blockers} onRepair={repair} />
      ) : null}
      {found.worktreeMoves ? (
        <WslDriveWorktreeMoveCard
          projectId={projectId}
          plan={found.worktreeMoves}
          runsWindowsGit={runsWindowsGit}
          isChecking={isChecking}
          hasOtherBlockers={blockers.length > 0}
          offersLineEndings={!runsWindowsGit && offersLineEndings(found)}
          onCheck={check}
          onResultCleared={onMoveResultCleared}
        />
      ) : null}
    </div>
  )
}

/** Git for Windows converts line endings here, and the repo doesn't say so to WSL Git. */
export function offersLineEndings({ preview }: WslDriveProjectCheck): boolean {
  return preview.repos.some(
    (repo) => repo.windowsAutocrlf === 'true' && repo.localAutocrlf === null
  )
}

/** The paths in the distro of a project still on WSL Git, once none on a drive needs Repair. */
export function useWorktreesToMoveFirst(projectId: string, isAsked: boolean): string[] | null {
  const [linked, setLinked] = useState<WslDriveProjectBlocker[]>([])
  const show = useEffectEvent((blockers: WslDriveProjectBlocker[]) => setLinked(blockers))
  useEffect(() => {
    if (!isAsked) {
      return
    }
    let current = true
    readWslLinkedWorktrees(projectId).then(
      (blockers) => (current ? show(blockers) : undefined),
      () => undefined
    )
    return () => {
      current = false
    }
  }, [projectId, isAsked])
  const needsRepair = withoutWorktrees(linked, looksInDistro).length > 0
  return isAsked && !needsRepair ? (worktreesInDistro(linked)?.paths ?? null) : null
}
