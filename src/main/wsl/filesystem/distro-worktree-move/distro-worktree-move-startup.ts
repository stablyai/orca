/**
 * Before the profile loads: finishes the worktree moves that journaled themselves. Git is settled
 * first, then the profile and the other stores follow the branch to its new folder.
 */
import { errorMessage } from '../../../../shared/errors/error-message'
import { getHistoryRoot, listWslHistoryRoots } from '../../../pty/history/terminal-history-paths'
import { journalDomainDatabasePath } from '../../../native-chat/agent-session-journal/database/journal-host-database'
import { orchestrationDbFile } from '../../../runtime/orchestration/db/orchestration-db-file'
import { gitExecFileAsync } from '../../../git/command-runner/git-exec-file'
import { commitSavedStateRekey } from '../saved-state-rekey-commit'
import { WslDriveUncKeyCollisionError } from '../wsl-drive-unc-identity-rewrite'
import {
  runRekeyStores,
  wslDriveUncConversionStores,
  type WslDriveUncConversionStore
} from '../wsl-drive-unc-conversion-stores'
import type { WindowsGitRunner } from '../wsl-drive-project-windows-git'
import {
  listDistroWorktreeMoves,
  removeDistroWorktreeMove,
  writeDistroWorktreeMove,
  type DistroWorktreeMove
} from './distro-worktree-move-journal'
import { rekeyDistroWorktree } from './distro-worktree-move-rekey'
import { settleDistroWorktreeMoves } from './distro-worktree-move-run'
import { isDistroWorktreeMoveComplete } from './distro-worktree-move-window-stores'

type StartupPaths = {
  userDataPath: string
  profileUserDataPath: string
  profileId: string
  onProgress?: () => void
}

const GIT_TIMEOUT_MS = 2 * 60_000
const PROGRESS_MS = 10_000

/** Never throws; what can't finish stays journaled for the next startup. */
export async function runPendingDistroWorktreeMoves(paths: StartupPaths): Promise<void> {
  // One Git step may outlast the backend's no-progress limit; its own timeout still ends it.
  const alive = setInterval(() => paths.onProgress?.(), PROGRESS_MS)
  try {
    await finishDistroWorktreeMoves({
      ...paths,
      git: async (args, cwd) =>
        (await gitExecFileAsync(args, { cwd, hostGit: true, timeout: GIT_TIMEOUT_MS })).stdout,
      stores: wslDriveUncConversionStores({
        daemonHistoryDir: getHistoryRoot(),
        shellHistoryRoots: [getHistoryRoot(), ...listWslHistoryRoots()],
        orchestrationDatabasePath: orchestrationDbFile(paths.userDataPath),
        chatJournalDatabasePath: journalDomainDatabasePath(paths.profileUserDataPath)
      })
    })
  } catch (error) {
    console.warn('[distro-worktree-move] Could not finish the moves:', errorMessage(error))
  } finally {
    clearInterval(alive)
  }
}

export async function finishDistroWorktreeMoves(
  deps: StartupPaths & { git: WindowsGitRunner; stores: readonly WslDriveUncConversionStore[] }
): Promise<void> {
  await settleDistroWorktreeMoves(deps, deps.profileId)
  for (const move of listDistroWorktreeMoves(deps.userDataPath)) {
    if (move.profileId !== deps.profileId || move.phase === 'prepared') {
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
    try {
      commitSavedStateRekey(
        deps,
        (saved) => rekeyDistroWorktree(saved, move),
        (ids) => update({ worktreeIds: [...new Map([...move.worktreeIds, ...ids])] })
      )
    } catch (error) {
      if (error instanceof WslDriveUncKeyCollisionError) {
        // Someone used the new folder in an older build meanwhile: both keep what they have.
        console.warn('[distro-worktree-move] Both folders have saved data:', errorMessage(error))
        removeDistroWorktreeMove(deps.userDataPath, move.migrationId)
        return
      }
      throw error
    }
    update({ phase: 'profile-rewritten' })
  }
  const failed = await runRekeyStores(deps, move, (rewrittenStores) => update({ rewrittenStores }))
  if (failed) {
    throw new Error(`${failed.store}: ${failed.detail}`)
  }
  if (isDistroWorktreeMoveComplete(move)) {
    removeDistroWorktreeMove(deps.userDataPath, move.migrationId)
  }
}
