/**
 * IPC for the move dialog's "Repair" on a `windows-git-worktrees` refusal. Windows only, gated like
 * a new move, from the main window only; refused while a move of the distro runs. Never boots the
 * distro: the repair checks it is running before it reads the share or runs Git.
 */
import type { WebContents } from 'electron'
import type { WslMoveRegistrar } from './wsl-move-windows'
import type {
  WslMoveWorktreeRepairRequest,
  WslWorktreeRepairResult
} from '#shared/wsl-move/wsl-worktree-repair-types'
import type { Store } from '../../persistence/loading-store/store'
import { readWslMoveMappedDrives } from '../../persistence/moving-wsl-projects/manifest-scope/wsl-move-mapped-drives'
import { repairWslMoveWindowsGitWorktrees } from '../../persistence/moving-wsl-projects/manifest-scope/wsl-move-worktree-repair'
import { isWslMoveRunning } from '../../persistence/moving-wsl-projects/orchestration/wsl-move-running-moves'
import { isLocalWslMoveRow } from '../../persistence/moving-wsl-projects/quiescence/wsl-move-scope-guard'
import { isWslDistroRunning } from '../../wsl/discovery/wsl-background-distro-gate'
import { runWslProcess } from '../../wsl/execution/wsl-runner'
import { wslHostsAcceptNewWork, wslHostsOptedIn } from '../../wsl/host-lifecycle/wsl-host-gate'
import { wslMoveMappedDrivePorts } from './wsl-move-mapped-drive-ports'

/** Read from now on, honoring a recent stop: only a running distro may have its share or Git used. */
const isDistroRunning = (distro: string): Promise<boolean> =>
  isWslDistroRunning(distro, { startedAfter: performance.now() })

const WSL_MOVE_WORKTREE_REPAIR_CHANNEL = 'wslMove:repairWindowsGitWorktrees'

// Repair rewrites a few small files per worktree; a slow share still finishes well inside this.
const REPAIR_TIMEOUT_MS = 60_000

const failed = (detail: string): WslWorktreeRepairResult => ({ outcome: 'failed', detail })

function parseRequest(request: unknown): WslMoveWorktreeRepairRequest | null {
  if (typeof request !== 'object' || request === null) {
    return null
  }
  const distro = 'distro' in request ? request.distro : undefined
  const repoId = 'repoId' in request ? request.repoId : undefined
  return typeof distro === 'string' && distro && typeof repoId === 'string' && repoId
    ? { distro, repoId }
    : null
}

export function registerWslMoveWorktreeRepairHandler(
  registrar: WslMoveRegistrar,
  store: Store,
  isMainWindowRenderer: (senderId: number) => boolean
): void {
  registrar.removeHandler(WSL_MOVE_WORKTREE_REPAIR_CHANNEL)
  registrar.handle(
    WSL_MOVE_WORKTREE_REPAIR_CHANNEL,
    async (
      event: { sender?: Pick<WebContents, 'id'> },
      request: unknown
    ): Promise<WslWorktreeRepairResult> => {
      const shares = wslMoveMappedDrivePorts(store).driveShares
      if (!shares || !wslHostsAcceptNewWork() || !wslHostsOptedIn(store.getSettings())) {
        return failed('unavailable')
      }
      if (!event.sender || !isMainWindowRenderer(event.sender.id)) {
        return failed('not-main-window')
      }
      const parsed = parseRequest(request)
      if (!parsed) {
        return failed('invalid-request')
      }
      // A running move has read these records; changing them under it would split its view.
      if (isWslMoveRunning(parsed.distro)) {
        return failed('move-running')
      }
      const repo = store.getRepos().find((entry) => entry.id === parsed.repoId)
      if (!repo || !isLocalWslMoveRow(repo)) {
        return failed('repo-missing')
      }
      // First: reading the drive's root goes through the share, which boots a stopped distro.
      if (!(await isDistroRunning(parsed.distro))) {
        return { outcome: 'distro-stopped', distro: parsed.distro }
      }
      const drives = await readWslMoveMappedDrives(
        { repos: [repo], folderWorkspaces: [] },
        parsed.distro,
        shares
      )
      return repairWslMoveWindowsGitWorktrees(
        {
          isDistroRunning,
          runHostGit: async (distro, cwd, args) => {
            const result = await runWslProcess({
              distro,
              program: 'git',
              args,
              cwd,
              loginPath: 'preferred',
              timeoutMs: REPAIR_TIMEOUT_MS,
              canStart: () => isDistroRunning(distro)
            })
            if (result.code !== 0) {
              console.warn('[wsl-move] git', args[0], 'failed:', result.code, result.stderr)
            }
            return { ok: result.code === 0, stdout: result.stdout }
          }
        },
        {
          repoPath: repo.path,
          distro: parsed.distro,
          mappedDrives: drives.mappedDrives
        }
      ).catch((error: unknown) => failed(error instanceof Error ? error.message : 'threw'))
    }
  )
}
