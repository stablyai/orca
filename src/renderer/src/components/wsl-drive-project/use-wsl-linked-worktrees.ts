import { useEffect, useState } from 'react'
import { toast } from 'sonner'
import type { Translate } from '@/i18n/use-translate'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import type { WslDriveProjectBlocker } from '#shared/wsl-move/wsl-drive-project-types'
import { repairWslDriveWorktrees } from './repair-wsl-drive-worktrees'
import { checkWslDriveProject, type WslDriveProjectCheck } from './wsl-drive-project-check'

/** The worktrees WSL Git linked, and what kept Orca from looking. Never reads a distro share. */
export async function readWslLinkedWorktrees(projectId: string): Promise<WslDriveProjectBlocker[]> {
  const preview = await window.api.wslDriveProject.preview(projectId, 'windows')
  return preview.blockers.filter(({ kind }) => kind !== 'not-wsl-runtime')
}

/** Reads a project's linked worktrees, and checks or repairs them only after a click. */
export function useWslLinkedWorktrees({
  projectId,
  t,
  repoIds,
  runsWindowsGit
}: {
  projectId: string
  t: Translate
  repoIds: readonly string[]
  runsWindowsGit: boolean
}): {
  linked: WslDriveProjectBlocker[]
  /** The last read failed, so `linked` may be out of date. */
  isUnread: boolean
  found: WslDriveProjectCheck | null
  isChecking: boolean
  readAgain: () => Promise<void>
  check: (options: { startDistro: boolean }) => Promise<void>
  repair: (repoId: string) => Promise<void>
} {
  const [linked, setLinked] = useState<WslDriveProjectBlocker[]>([])
  const [isUnread, setIsUnread] = useState(false)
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
    if (!(await repairWslDriveWorktrees({ projectId, repoId, target: 'windows' }, t))) {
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
  return { linked, isUnread, found, isChecking, readAgain, check, repair }
}

const useWorktreeFolders = (repoIds: readonly string[]): string =>
  useAppStoreKey('repos', (repos) =>
    repos
      .flatMap((repo) => (repoIds.includes(repo.id) ? (repo.worktreeBasePath ?? '') : []))
      .join('\n')
  )
