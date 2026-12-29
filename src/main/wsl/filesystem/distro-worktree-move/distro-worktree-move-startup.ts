/**
 * Before the profile loads: finishes the worktree moves that journaled themselves. Git is settled
 * first, then the profile and the other stores follow the branches to their new folders.
 */
import { errorMessage } from '#shared/errors/error-message'
import { getHistoryRoot, listWslHistoryRoots } from '../../../pty/history/terminal-history-paths'
import { journalDomainDatabasePath } from '../../../native-chat/agent-session-journal/database/journal-host-database'
import { orchestrationDbFile } from '../../../runtime/orchestration/db/orchestration-db-file'
import { gitExecFileAsync } from '../../../git/command-runner/git-exec-file'
import { commitSavedStateRekey } from '../saved-state-rekey-commit'
import {
  runRekeyStores,
  wslDriveUncConversionStores,
  type WslDriveUncConversionStore
} from '../wsl-drive-unc-conversion-stores'
import { applyWslDriveUncWorktreeLinks, type WorktreeLinkIo } from '../wsl-drive-unc-worktree-links'
import {
  alignWslDriveProjectLineEndings,
  LineEndingsNotSetError,
  type WindowsGitRunner
} from '../wsl-drive-project-windows-git'
import {
  listDistroWorktreeMoves,
  writeDistroWorktreeMove,
  type DistroWorktreeMove
} from './distro-worktree-move-journal'
import { unlockTarget } from './distro-worktree-move-git'
import {
  movedFoldersOf,
  rekeyDistroWorktrees,
  type DistroWorktreesRekey
} from './distro-worktree-move-rekey'
import { settleDistroWorktreeMoves } from './distro-worktree-move-run'
import { foldersLeftBehind } from './distro-worktree-saved-state'
import { isDistroWorktreeMoveComplete } from './distro-worktree-move-window-stores'

type StartupPaths = {
  userDataPath: string
  profileUserDataPath: string
  profileId: string
  onProgress?: () => void
}

// Below the backend's 30 s no-progress limit; the next startup goes on where a step was cut off.
const GIT_TIMEOUT_MS = 25_000

/** Never throws; what can't finish stays journaled for the next startup. */
export async function runPendingDistroWorktreeMoves(paths: StartupPaths): Promise<void> {
  try {
    await finishDistroWorktreeMoves({
      ...paths,
      git: async (args, cwd) => {
        paths.onProgress?.()
        return (await gitExecFileAsync(args, { cwd, hostGit: true, timeout: GIT_TIMEOUT_MS }))
          .stdout
      },
      stores: wslDriveUncConversionStores({
        daemonHistoryDir: getHistoryRoot(),
        shellHistoryRoots: [getHistoryRoot(), ...listWslHistoryRoots()],
        orchestrationDatabasePath: orchestrationDbFile(paths.userDataPath),
        chatJournalDatabasePath: journalDomainDatabasePath(paths.profileUserDataPath)
      })
    })
  } catch (error) {
    console.warn('[distro-worktree-move] Could not finish the moves:', errorMessage(error))
  }
}

export async function finishDistroWorktreeMoves(
  deps: StartupPaths & {
    git: WindowsGitRunner
    stores: readonly WslDriveUncConversionStore[]
    worktreeLinkIo?: WorktreeLinkIo
  }
): Promise<void> {
  await settleDistroWorktreeMoves(deps, deps.profileId)
  for (const move of listDistroWorktreeMoves(deps.userDataPath)) {
    if (
      move.profileId !== deps.profileId ||
      move.phase === 'prepared' ||
      move.phase === 'left' ||
      move.phase === 'finished'
    ) {
      continue
    }
    deps.onProgress?.()
    try {
      await followBranch(deps, move)
    } catch (error) {
      console.warn('[distro-worktree-move] Saved state can not follow yet:', errorMessage(error))
    }
  }
}

/** 'failed' is what the notice tells; the move itself goes on. */
async function writeLineEndings(
  git: WindowsGitRunner,
  { lineEndings, projectId }: DistroWorktreeMove,
  { state }: DistroWorktreesRekey
): Promise<Pick<DistroWorktreeMove, 'lineEndings' | 'lineEndingsNotSetIn'>> {
  if (lineEndings !== 'asked') {
    return { lineEndings: undefined }
  }
  try {
    await alignWslDriveProjectLineEndings(
      {
        getProjects: () => state.projects,
        getRepos: () => state.repos,
        runWindowsGit: git
      },
      projectId
    )
    return { lineEndings: undefined }
  } catch (error) {
    console.warn('[distro-worktree-move] Could not align line endings:', errorMessage(error))
    return {
      lineEndings: 'failed',
      ...(error instanceof LineEndingsNotSetError && { lineEndingsNotSetIn: error.repoPaths })
    }
  }
}

async function followBranch(
  deps: Parameters<typeof finishDistroWorktreeMoves>[0],
  journaled: DistroWorktreeMove
): Promise<void> {
  let move = journaled
  const update = (changes: Partial<DistroWorktreeMove>): void => {
    move = { ...move, ...changes }
    writeDistroWorktreeMove(deps.userDataPath, move)
  }
  if (move.phase === 'checked-out') {
    for (const { entry, targetPath } of move.worktrees) {
      await unlockTarget({ entry, targetPath, migrationId: move.migrationId })
    }
    let rekeyed: DistroWorktreesRekey | null = null
    commitSavedStateRekey(
      deps,
      (saved) =>
        (rekeyed = rekeyDistroWorktrees(saved, {
          ...move,
          stayed: [...move.stayed, ...foldersLeftBehind(saved, move)]
        })),
      // The window's stores follow later, by the same folders.
      (ids) =>
        update({
          ...(rekeyed && {
            stayed: rekeyed.stayed,
            worktrees: rekeyed.worktrees,
            ...(rekeyed.followed.length > 0 && { followed: rekeyed.followed })
          }),
          worktreeIds: [...new Map([...move.worktreeIds, ...ids])]
        })
    )
    // One it can't write now, such as on a missing drive, is left to Repair in the project's settings.
    await applyWslDriveUncWorktreeLinks(move.driveLinks ?? [], deps.worktreeLinkIo)
    const lineEndings = rekeyed ? await writeLineEndings(deps.git, move, rekeyed) : {}
    update({ phase: 'profile-rewritten', lineEndings: undefined, ...lineEndings })
  }
  const failed = await runRekeyStores(
    deps,
    { ...move, movedFolders: movedFoldersOf(move) },
    (rewrittenStores) => update({ rewrittenStores })
  )
  if (failed) {
    throw new Error(`${failed.store}: ${failed.detail}`)
  }
  if (isDistroWorktreeMoveComplete(move)) {
    update({ phase: 'finished' })
  }
}
