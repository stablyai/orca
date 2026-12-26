import React, { useEffect, useEffectEvent, useState } from 'react'
import { toast } from 'sonner'
import { useAppStoreKey } from '@/store/use-app-store-keys'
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
import {
  looksInDistro,
  useHasWorkspaceInDistro,
  withoutRepair,
  withoutWorktrees,
  worktreesInDistro
} from './wsl-worktrees-in-distro'
import { WslDriveLinksUnknown } from './WslDriveLinksUnknown'

/** The worktrees WSL Git linked, and what kept Orca from looking. Never reads a distro share. */
export async function readWslLinkedWorktrees(projectId: string): Promise<WslDriveProjectBlocker[]> {
  const preview = await window.api.wslDriveProject.preview(projectId, 'windows')
  return preview.blockers.filter(({ kind }) => kind !== 'not-wsl-runtime')
}

/**
 * Worktrees Git for Windows can't follow: Repair for those on a drive, then the move for those in the
 * distro; on WSL Git the move takes both. The distro is read only after a click. Key it by project.
 */
export function WslDriveLinkedWorktrees({
  projectId,
  repoIds,
  distro,
  isDistroMissing,
  runsWindowsGit,
  onMoveResultCleared
}: {
  projectId: string
  repoIds: readonly string[]
  distro: string
  isDistroMissing: boolean
  /** Otherwise only a project with worktrees in the distro shows anything. */
  runsWindowsGit: boolean
  onMoveResultCleared: () => void
}): React.JSX.Element | null {
  const t = useTranslate()
  const [linked, setLinked] = useState<WslDriveProjectBlocker[]>([])
  const [isUnread, setIsUnread] = useState(false)
  const hasWorkspaceInDistro = useHasWorkspaceInDistro(repoIds)
  // Another folder for new workspaces can be what the read waited for.
  const worktreeFolders = useWorktreeFolders(repoIds)
  const [found, setFound] = useState<WslDriveProjectCheck | null>(null)
  const [isChecking, setIsChecking] = useState(false)
  useEffect(() => {
    let current = true
    readWslLinkedWorktrees(projectId).then(
      (blockers) => {
        if (current) {
          setLinked(blockers)
          setIsUnread(false)
        }
      },
      () => (current ? setIsUnread(true) : undefined)
    )
    return () => {
      current = false
    }
  }, [projectId, worktreeFolders])
  const readAgain = async (): Promise<void> => {
    setIsChecking(true)
    try {
      setLinked(await readWslLinkedWorktrees(projectId))
      setIsUnread(false)
    } catch {
      setIsUnread(true)
    }
    setIsChecking(false)
  }
  const check = async ({ startDistro }: { startDistro: boolean }): Promise<void> => {
    setIsChecking(true)
    try {
      setFound(
        await checkWslDriveProject(projectId, startDistro, { target: 'windows', runsWindowsGit })
      )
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
  const unknown = withoutRepair(linked)
  if (!found && linked.length === unknown.length && (isUnread || unknown.length > 0)) {
    return runsWindowsGit || hasWorkspaceInDistro ? (
      <WslDriveLinksUnknown
        blockers={isUnread ? null : unknown}
        isChecking={isChecking}
        onCheckAgain={() => void readAgain()}
      />
    ) : null
  }
  if (!runsWindowsGit && !inDistro) {
    return null
  }
  const blockers = found
    ? found.otherBlockers
    : runsWindowsGit
      ? withoutWorktrees(linked, looksInDistro)
      : []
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

/** The paths in the distro of a project still on WSL Git. */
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
  return isAsked ? (worktreesInDistro(linked)?.paths ?? null) : null
}

const useWorktreeFolders = (repoIds: readonly string[]): string =>
  useAppStoreKey('repos', (repos) =>
    repos
      .flatMap((repo) => (repoIds.includes(repo.id) ? (repo.worktreeBasePath ?? '') : []))
      .join('\n')
  )
