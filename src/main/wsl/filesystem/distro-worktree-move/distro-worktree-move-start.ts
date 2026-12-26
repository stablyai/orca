/**
 * Moves all of a project's worktrees out of its distro: checks them again, puts their terminals to
 * sleep, gives each branch its new folder and restarts. The next startup lets saved state follow and
 * switches the project to Git for Windows (distro-worktree-move-startup.ts) before the window opens.
 */
import { errorMessage } from '#shared/errors/error-message'
import type { PersistedState } from '#shared/orca-profiles/persisted-state-types'
import type {
  DistroWorktreeMoveCheck,
  DistroWorktreeMoveRequest,
  DistroWorktreeMoveResult,
  MovedDistroWorktreeOutcome
} from '#shared/wsl-move/distro-worktree-move-types'
import type { WslDriveProjectPreview } from '#shared/wsl-move/wsl-drive-project-types'
import type { WslMoveRefusal } from '#shared/wsl-move/wsl-move-driver-types'
import { folderWorkspaceKey } from '#shared/workspace/identity/workspace-scope'
import type { WslMoveTerminalScope } from '../../../persistence/moving-wsl-projects/execution/wsl-move-driver-ports'
import {
  isDistroWorktreeMoveSettled,
  listDistroWorktreeMoves,
  type MovingDistroWorktree
} from './distro-worktree-move-journal'
import { checkDistroWorktrees, type DistroWorktreeMovePlanDeps } from './distro-worktree-move-plan'
import type { DistroMoveDriveLinks } from './distro-worktree-drive-links'
import { rekeyDistroWorktrees } from './distro-worktree-move-rekey'
import { runDistroWorktreeMove, type ConfirmedDistroWorktrees } from './distro-worktree-move-run'
import { findResumableAgents, foldersOfWorkspaces } from './distro-worktree-saved-state'

export type DistroWorktreeMoveStartDeps = {
  userDataPath: string
  profileId: string
  plan: DistroWorktreeMovePlanDeps
  /** What keeps the project from switching to Git for Windows. */
  previewProject: (projectId: string) => Promise<WslDriveProjectPreview>
  /** The worktrees on the drive, which switch to Git for Windows along with the project. */
  planDriveLinks: (projectId: string, moving: ReadonlySet<string>) => Promise<DistroMoveDriveLinks>
  /** Gives WSL Git the line endings Git for Windows uses; only when the user asked for it. */
  alignLineEndings: (projectId: string) => Promise<unknown>
  /** A drive path as the distro names it. */
  inDistro: (distro: string, windowsPath: string) => string | Promise<string>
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
  const { projectId } = request
  if (
    listDistroWorktreeMoves(userDataPath).some(
      (move) => move.profileId === profileId && !isDistroWorktreeMoveSettled(move)
    )
  ) {
    return { outcome: 'move-pending' }
  }
  const targets = new Map(request.worktrees.map(({ path, targetPath }) => [path, targetPath]))
  const checks = await checkDistroWorktrees(deps.plan, projectId, targets)
  if (checks.outcome !== 'checked') {
    return checks
  }
  const { distro } = checks
  const worktrees: MovingDistroWorktree[] = []
  for (const { repoIds, repoPath, entry, check } of checks.worktrees) {
    const asked = request.worktrees.find(({ path }) => path === check.path)
    // One that isn't asked for would be left without a Git that can read it.
    if (!check.canMove || check.branch !== asked?.branch || check.commit !== asked.commit) {
      return { outcome: 'changed', worktrees: checks.worktrees.map((row) => row.check) }
    }
    worktrees.push({
      repoIds,
      repoPath,
      entry,
      oldPath: check.path,
      targetPath: asked.targetPath,
      targetInDistro: await deps.inDistro(distro, asked.targetPath),
      onlyInOldFolder: check.onlyInOldFolder,
      branch: check.branch,
      commit: check.commit
    })
  }
  if (worktrees.length === 0 || worktrees.length !== request.worktrees.length) {
    return { outcome: 'changed', worktrees: checks.worktrees.map((row) => row.check) }
  }
  const moving = new Set(worktrees.map(({ oldPath }) => oldPath))
  const blockers = (await deps.previewProject(projectId)).blockers.filter(
    // Its worktrees are looked at below; and it may be on Git for Windows already.
    ({ kind }) => kind !== 'wsl-authored-worktrees' && kind !== 'not-wsl-runtime'
  )
  if (blockers.length > 0) {
    return { outcome: 'project-blocked', blockers }
  }
  const drive = await deps.planDriveLinks(projectId, moving)
  if (drive.blocked.length > 0) {
    return { outcome: 'drive-worktrees-blocked', records: drive.blocked }
  }
  const confirmed: ConfirmedDistroWorktrees = {
    profileId,
    projectId,
    distro,
    worktrees,
    stayed: checks.recordedPaths.filter((path) => !moving.has(path)),
    ...(drive.links.length > 0 && { driveLinks: drive.links })
  }
  // Before the terminals sleep, and again after, on what Sleep saved.
  const saved = await deps.readProfileState()
  const before = readScope(saved, confirmed)
  if ('outcome' in before) {
    return before
  }
  const scope = { workspaceIds: [...before.ids], workspaceKeys: before.ids }
  if (await deps.hasAgentTerminal(scope)) {
    const withAgent: string[] = []
    for (const id of before.ids) {
      if (await deps.hasAgentTerminal({ workspaceIds: [id], workspaceKeys: new Set([id]) })) {
        withAgent.push(id)
      }
    }
    return {
      outcome: 'agents-open',
      openChats: [],
      folders: foldersOfWorkspaces(saved, distro, withAgent)
    }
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
  const checkAgain = async ({
    oldPath,
    targetPath
  }: MovingDistroWorktree): Promise<DistroWorktreeMoveCheck> => {
    const again = await checkDistroWorktrees(
      deps.plan,
      projectId,
      new Map([[oldPath, targetPath]]),
      oldPath
    ).catch((error: unknown) => {
      console.warn('[distro-worktree-move] Could not check a worktree again:', error)
      return null
    })
    return (
      (again?.outcome === 'checked' ? again.worktrees[0]?.check : undefined) ?? {
        path: oldPath,
        canMove: false,
        blocker: { kind: 'check-failed' }
      }
    )
  }
  let outcomes: MovedDistroWorktreeOutcome[]
  try {
    outcomes = await runDistroWorktreeMove(
      { userDataPath, git: deps.plan.runWindowsGit, check: checkAgain, now: deps.now },
      confirmed
    )
  } catch (error) {
    // Its journal stays, and only a startup settles it.
    deps.restart()
    return { outcome: 'restarting-unsettled', detail: errorMessage(error) }
  }
  if (outcomes.some(({ outcome }) => outcome !== 'checked-out')) {
    return { outcome: 'not-moved', worktrees: outcomes }
  }
  if (request.alignLineEndings) {
    await deps.alignLineEndings(projectId).catch((error: unknown) => {
      console.warn('[distro-worktree-move] Could not align line endings:', errorMessage(error))
    })
  }
  deps.restart()
  return { outcome: 'restarting' }
}

/** The workspaces that move, or why their saved state can't follow. */
function readScope(
  saved: PersistedState,
  confirmed: ConfirmedDistroWorktrees
): { ids: Set<string> } | DistroWorktreeMoveResult {
  // Also those that would stay behind: whether Git makes their folder again isn't known yet.
  const { worktreeIds, worktrees, followed } = rekeyDistroWorktrees(saved, confirmed)
  const both = worktrees.find(({ keepsSavedState }) => keepsSavedState)
  if (both) {
    return { outcome: 'saved-data-conflict', detail: both.oldPath }
  }
  const ids = new Set([
    ...worktreeIds.keys(),
    ...followed.flatMap(({ folderWorkspaceId }) =>
      folderWorkspaceId ? folderWorkspaceKey(folderWorkspaceId) : []
    )
  ])
  const agents = findResumableAgents(saved, ids)
  return agents
    ? {
        outcome: 'agents-open',
        openChats: agents.openChats,
        folders: foldersOfWorkspaces(saved, confirmed.distro, agents.workspaceIds)
      }
    : { ids }
}
