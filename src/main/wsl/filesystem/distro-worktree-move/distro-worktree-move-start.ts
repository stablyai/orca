/**
 * Moves the worktrees a user confirmed out of a distro: checks them again, puts their terminals to
 * sleep, gives each branch its new folder and restarts. The next startup lets saved state follow
 * (distro-worktree-move-startup.ts) before the window opens.
 */
import { errorMessage } from '../../../../shared/errors/error-message'
import type { PersistedState } from '../../../../shared/orca-profiles/persisted-state-types'
import type {
  DistroWorktreeMoveCheck,
  DistroWorktreeMoveRequest,
  DistroWorktreeMoveResult,
  MovedDistroWorktreeOutcome
} from '../../../../shared/wsl-move/distro-worktree-move-types'
import type { WslMoveRefusal } from '../../../../shared/wsl-move/wsl-move-driver-types'
import type { WslMoveTerminalScope } from '../../../persistence/moving-wsl-projects/execution/wsl-move-driver-ports'
import { WslDriveUncKeyCollisionError } from '../wsl-drive-unc-identity-rewrite'
import { listDistroWorktreeMoves } from './distro-worktree-move-journal'
import { checkDistroWorktrees, type DistroWorktreeMovePlanDeps } from './distro-worktree-move-plan'
import { findResumableAgents, rekeyDistroWorktree } from './distro-worktree-move-rekey'
import { runDistroWorktreeMove, type ConfirmedDistroWorktree } from './distro-worktree-move-run'

export type DistroWorktreeMoveStartDeps = {
  userDataPath: string
  profileId: string
  plan: DistroWorktreeMovePlanDeps
  /** A drive path as the distro names it. */
  inDistro: (distro: string, windowsPath: string) => string
  /** The saved profile, flushed first. */
  readProfileState: () => Promise<PersistedState>
  /** Whether an agent, working or not, runs in one of the terminals. */
  hasAgentTerminal: (scope: WslMoveTerminalScope) => Promise<boolean>
  pause: (scope: WslMoveTerminalScope) => Promise<{ panes: readonly unknown[] } | WslMoveRefusal>
  restart: () => void
  now: () => Date
}

// The journal comes only after the checks and the sleep; a second call meanwhile must not start.
const startingProfiles = new Set<string>()

export async function startDistroWorktreeMove(
  deps: DistroWorktreeMoveStartDeps,
  request: DistroWorktreeMoveRequest
): Promise<DistroWorktreeMoveResult> {
  if (startingProfiles.has(deps.profileId)) {
    return { outcome: 'move-pending' }
  }
  startingProfiles.add(deps.profileId)
  try {
    return await checkSleepAndMove(deps, request)
  } finally {
    startingProfiles.delete(deps.profileId)
  }
}

async function checkSleepAndMove(
  deps: DistroWorktreeMoveStartDeps,
  request: DistroWorktreeMoveRequest
): Promise<DistroWorktreeMoveResult> {
  const { userDataPath, profileId } = deps
  if (
    listDistroWorktreeMoves(userDataPath).some(
      (move) => move.profileId === profileId && move.phase !== 'profile-rewritten'
    )
  ) {
    return { outcome: 'move-pending' }
  }
  const targets = new Map(request.worktrees.map(({ path, targetPath }) => [path, targetPath]))
  const checks = await checkDistroWorktrees(deps.plan, request, targets)
  if (checks.outcome !== 'checked') {
    return checks
  }
  const confirmed: ConfirmedDistroWorktree[] = []
  for (const { path, branch, commit, targetPath } of request.worktrees) {
    const found = checks.worktrees.find(({ check }) => check.path === path)
    if (!found?.check.canMove || found.check.branch !== branch || found.check.commit !== commit) {
      return { outcome: 'changed', worktrees: checks.worktrees.map(({ check }) => check) }
    }
    confirmed.push({
      profileId,
      distro: checks.distro,
      repoId: request.repoId,
      repoPath: checks.repoPath,
      entry: found.entry,
      oldPath: path,
      targetPath,
      targetInDistro: deps.inDistro(checks.distro, targetPath),
      stayed: checks.recordedPaths.filter((recorded) => recorded !== path),
      onlyInOldFolder: found.check.onlyInOldFolder,
      branch,
      commit
    })
  }
  if (confirmed.length === 0) {
    return { outcome: 'changed', worktrees: [] }
  }
  // Before the terminals sleep, and again after, on what Sleep saved.
  const before = readScope(await deps.readProfileState(), confirmed)
  if ('outcome' in before) {
    return before
  }
  const scope = { workspaceIds: [...before.ids], workspaceKeys: before.ids }
  if (await deps.hasAgentTerminal(scope)) {
    return { outcome: 'agents-open', openChats: [] }
  }
  const paused = await deps.pause(scope)
  if ('outcome' in paused) {
    return paused.code === 'wsl_move_terminals_blocked'
      ? { outcome: 'terminals-blocked', blockers: paused.blockers ?? [] }
      : { outcome: 'pause-failed', detail: paused.detail ?? paused.code }
  }
  const after = readScope(await deps.readProfileState(), confirmed)
  if ('outcome' in after) {
    return after
  }
  const check = async (path: string): Promise<DistroWorktreeMoveCheck> => {
    const target = targets.get(path)
    const again = await checkDistroWorktrees(
      deps.plan,
      request,
      new Map([[path, target ?? '']])
    ).catch((error: unknown) => {
      console.warn('[distro-worktree-move] Could not check a worktree again:', error)
      return null
    })
    return (
      (again?.outcome === 'checked' ? again.worktrees[0]?.check : undefined) ?? {
        path,
        canMove: false,
        blocker: { kind: 'check-failed' }
      }
    )
  }
  const worktrees: MovedDistroWorktreeOutcome[] = []
  for (const worktree of confirmed) {
    const path = worktree.oldPath
    try {
      const outcome = await runDistroWorktreeMove(
        { userDataPath, git: deps.plan.runWindowsGit, check: () => check(path), now: deps.now },
        worktree
      )
      worktrees.push({ path, ...outcome })
    } catch (error) {
      // Its journal stays, and only a startup settles it.
      worktrees.push({ path, outcome: 'unsettled', detail: errorMessage(error) })
      break
    }
  }
  if (!worktrees.some(({ outcome }) => outcome === 'checked-out' || outcome === 'unsettled')) {
    return { outcome: 'not-moved', worktrees }
  }
  deps.restart()
  return { outcome: 'restarting', worktrees }
}

/** The workspaces that move, or why their saved state can't follow. */
function readScope(
  saved: PersistedState,
  confirmed: readonly ConfirmedDistroWorktree[]
): { ids: Set<string> } | DistroWorktreeMoveResult {
  const ids = new Set<string>()
  let state = saved
  try {
    for (const worktree of confirmed) {
      const rekeyed = rekeyDistroWorktree(state, worktree)
      state = rekeyed.state
      ;[...rekeyed.worktreeIds.keys()].forEach((id) => ids.add(id))
    }
  } catch (error) {
    if (error instanceof WslDriveUncKeyCollisionError) {
      return { outcome: 'saved-data-conflict', detail: errorMessage(error) }
    }
    throw error
  }
  const agents = findResumableAgents(saved, ids)
  return agents ? { outcome: 'agents-open', ...agents } : { ids }
}
