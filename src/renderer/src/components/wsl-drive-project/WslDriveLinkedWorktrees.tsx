import React, { useEffect, useEffectEvent, useState } from 'react'
import { useTranslate } from '@/i18n/use-translate'
import type { WslDriveProjectBlocker } from '#shared/wsl-move/wsl-drive-project-types'
import {
  WslDriveProjectBlockers,
  wslDriveProjectBlockerRepairable
} from './WslDriveProjectBlockers'
import { WslDriveWorktreeMoveCard } from './WslDriveWorktreeMoveCard'
import { WslDriveWorktreesInDistro } from './WslDriveWorktreesInDistro'
import type { WslDriveProjectCheck } from './wsl-drive-project-check'
import {
  looksInDistro,
  useHasWorkspaceInDistro,
  withoutRepair,
  withoutWorktrees,
  worktreesInDistro
} from './wsl-worktrees-in-distro'
import { WslDriveLinksUnknown } from './WslDriveLinksUnknown'
import { readWslLinkedWorktrees, useWslLinkedWorktrees } from './use-wsl-linked-worktrees'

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
  const hasWorkspaceInDistro = useHasWorkspaceInDistro(repoIds)
  const { linked, isUnread, found, isChecking, readAgain, check, repair } = useWslLinkedWorktrees({
    projectId,
    t,
    repoIds,
    runsWindowsGit
  })
  const inDistro = worktreesInDistro(projectId, linked)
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
      ? withoutWorktrees(linked, looksInDistro(projectId))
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
  return isAsked ? (worktreesInDistro(projectId, linked)?.paths ?? null) : null
}
