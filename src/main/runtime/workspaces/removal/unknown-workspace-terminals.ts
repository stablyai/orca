import { lstat } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { errorMessage } from '#shared/errors/error-message'
import type { Repo } from '#shared/repository/repo-types'
import type { WorktreeMeta } from '#shared/worktree/meta-types'
import { getRepoIdFromWorktreeId, worktreeIdsEqual } from '#shared/worktree/id'
import { resolveProcessCwd } from '../../../providers/working-directory/process-cwd'
import {
  trackUnseenTerminalCleanup,
  type UnseenTerminalCleanupOutcome
} from '../../../telemetry/unseen-terminal-cleanup-telemetry'
import { localWorktreePathPresence } from '../../../workspaces/catalog/local-worktree-path-presence'
import { unlistedWorktreesNeedProof } from '../../../workspaces/removal/unlisted-worktree-proof'
import type { TerminalStopProject } from './missing-worktree-terminal-reconciliation'
import type { UnknownWorkspaceTerminal } from '../../terminal/adoption/unshown-live-terminal-placement'

type LiveTerminal = UnknownWorkspaceTerminal & { rootPid: number | undefined }

type UnknownWorkspaceTerminalsHost = {
  getRepos(): readonly Repo[]
  getAllWorktreeMeta(): Record<string, Pick<WorktreeMeta, 'priorWorktreeIds'>>
  /** Null once the terminal ended or was filed under another workspace. */
  findLive(terminal: UnknownWorkspaceTerminal): LiveTerminal | null
  /** Which of these a fresh Git listing proves removed; null when it proves nothing. */
  provenRemoved(repo: Repo, worktreeIds: readonly string[]): Promise<string[] | null>
  /** Ends these terminals and no other one filed under the same workspace; resolves to those that ended. */
  stop(
    repo: TerminalStopProject,
    terminals: readonly UnknownWorkspaceTerminal[]
  ): Promise<ReadonlySet<string>>
  /** Projects removed in Orca whose terminals were not yet seen ended, as saved on disk. */
  removedProjects: { list(): readonly string[]; forget(id: string): void }
  /** The projects of every local terminal still running; null when the answer cannot rule one out. */
  listRunningProjectIds(): Promise<ReadonlySet<string> | null>
}

const OUTCOMES_WORST_FIRST: UnseenTerminalCleanupOutcome[] = ['stop_failed', 'not_proven', 'ended']

/** Ends live terminals of removed workspaces and projects. Whatever is not proven keeps running and is logged. */
export class UnknownWorkspaceTerminals {
  private pending: Promise<void> = Promise.resolve()

  constructor(private readonly host: UnknownWorkspaceTerminalsHost) {}

  /** One pass at a time: the next one finds this one's terminals ended. */
  end(terminals: readonly UnknownWorkspaceTerminal[]): Promise<void> {
    if (terminals.length === 0 && this.host.removedProjects.list().length === 0) {
      return this.pending
    }
    this.pending = this.pending
      .then(() => this.endOnce(terminals))
      .catch((error: unknown) => {
        console.warn('[worktrees] checking terminals of unknown workspaces failed', error)
      })
    return this.pending
  }

  private async endOnce(terminals: readonly UnknownWorkspaceTerminal[]): Promise<void> {
    const outcomes = new Set<UnseenTerminalCleanupOutcome>()
    const byRepo = Map.groupBy(
      terminals.flatMap((terminal) => this.host.findLive(terminal) ?? []),
      ({ worktreeId }) => getRepoIdFromWorktreeId(worktreeId)
    )
    for (const id of await this.endRemovedProjects(byRepo)) {
      byRepo.delete(id)
    }
    for (const [repoId, group] of byRepo) {
      const repos = this.host.getRepos().filter(({ id }) => id === repoId)
      const [repo] = repos
      if (!repo || repos.length > 1 || !unlistedWorktreesNeedProof(repo)) {
        logLeftRunning(group, 'not in one Git project on this computer')
        continue
      }
      try {
        await this.endInRepo(repo, group, outcomes)
      } catch (error) {
        logLeftRunning(group, errorMessage(error))
        outcomes.add('not_proven')
      }
    }
    const worst = OUTCOMES_WORST_FIRST.find((outcome) => outcomes.has(outcome))
    if (worst) {
      trackUnseenTerminalCleanup('workspace', worst)
    }
  }

  /** Only the saved record proves a project removed: an unlisted one may belong to a restored or another profile. */
  private async endRemovedProjects(
    byRepo: ReadonlyMap<string, readonly LiveTerminal[]>
  ): Promise<string[]> {
    const { removedProjects } = this.host
    const isRegistered = (projectId: string): boolean =>
      this.host.getRepos().some(({ id }) => id === projectId)
    const removedIds: string[] = []
    const found: string[] = []
    for (const id of removedProjects.list()) {
      if (isRegistered(id)) {
        removedProjects.forget(id)
        continue
      }
      removedIds.push(id)
      const terminals = byRepo.get(id)
      if (terminals) {
        found.push(id)
        await this.host.stop({ id, path: '' }, terminals)
      }
    }
    if (removedIds.length === 0) {
      return []
    }
    const running = await this.host.listRunningProjectIds().catch(() => null)
    for (const id of removedIds) {
      if (running && !running.has(id)) {
        removedProjects.forget(id)
      }
    }
    if (found.length > 0) {
      const outcome = !running
        ? 'not_proven'
        : found.some((id) => running.has(id))
          ? 'stop_failed'
          : 'ended'
      console.warn(`[worktrees] terminals of removed projects: ${outcome}`, found)
      trackUnseenTerminalCleanup('project', outcome)
    }
    return removedIds
  }

  private async endInRepo(
    repo: Repo,
    terminals: readonly LiveTerminal[],
    outcomes: Set<UnseenTerminalCleanupOutcome>
  ): Promise<void> {
    const removedIds = await this.host.provenRemoved(repo, [
      ...new Set(terminals.map(({ worktreeId }) => worktreeId))
    ])
    const moved = new Set<LiveTerminal>()
    for (const terminal of terminals) {
      if (removedIds?.includes(terminal.worktreeId) && (await runsInLinkedCheckout(terminal))) {
        moved.add(terminal)
      }
    }
    // Checked last, so a rename during the reads above still counts.
    const isGone = (terminal: LiveTerminal): boolean =>
      removedIds?.includes(terminal.worktreeId) === true &&
      !moved.has(terminal) &&
      !this.wasRenamed(terminal.worktreeId)
    const gone = terminals.filter(isGone)
    const kept = terminals.filter((terminal) => !gone.includes(terminal))
    if (kept.length > 0) {
      logLeftRunning(kept, removedIds ? 'the workspace may still exist' : 'no current Git listing')
      outcomes.add('not_proven')
    }
    if (gone.length === 0) {
      return
    }
    const ended = await this.host.stop(repo, gone)
    if (ended.size > 0) {
      console.warn('[worktrees] ended terminals of removed workspaces', [...ended])
      outcomes.add('ended')
    }
    const failed = gone.filter(({ ptyId }) => !ended.has(ptyId))
    if (failed.length > 0) {
      logLeftRunning(failed, 'the stop failed')
      outcomes.add('stop_failed')
    }
  }

  private wasRenamed(worktreeId: string): boolean {
    return Object.values(this.host.getAllWorktreeMeta()).some((meta) =>
      meta.priorWorktreeIds?.some((id) => worktreeIdsEqual(id, worktreeId))
    )
  }
}

/** `git worktree move` makes the old id look removed, but takes a running shell's folder along. */
async function runsInLinkedCheckout({ rootPid }: LiveTerminal): Promise<boolean> {
  const cwd = rootPid === undefined ? '' : await resolveProcessCwd(rootPid)
  if (cwd === '' || (await localWorktreePathPresence(cwd)) === 'missing') {
    return false
  }
  for (let folder = cwd; ; folder = dirname(folder)) {
    const marker = await lstat(join(folder, '.git')).catch(() => null)
    if (marker || dirname(folder) === folder) {
      return marker?.isFile() === true
    }
  }
}

function logLeftRunning(terminals: readonly UnknownWorkspaceTerminal[], reason: string): void {
  console.warn(
    `[worktrees] left terminals of unknown workspaces running: ${reason}`,
    terminals.map(({ ptyId }) => ptyId)
  )
}
