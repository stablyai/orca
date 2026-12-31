import { mapWithConcurrency } from '#shared/concurrency/map-with-concurrency'
import type { PtyIncarnationId } from '#shared/terminal/pty/lifecycle/pty-incarnation'
import { workspaceOfPtyId } from '#shared/terminal/pty/lifecycle/moved-pty-workspace'
import { parsePtySessionId } from '#shared/terminal/pty/lifecycle/pty-session-id-format'
import { getRepoIdFromWorktreeId, worktreeIdsEqual } from '#shared/worktree/id'
import { readTerminalHistoryMetaAsync } from '../../../daemon/history/storage/terminal-history-metadata'
import { getDaemonHistoryDirPath } from '../../../daemon/launch/daemon-launch-paths'
import { isCheckoutEntryGone } from '../../../git/worktrees/checkout-entry'
import type { PtyProcessInfo } from '../../../providers/pty/process-info'
import { resolveProcessCwd } from '../../../providers/working-directory/process-cwd'
import {
  trackUnseenTerminalCleanup,
  type UnseenTerminalCleanupOutcome
} from '../../../telemetry/unseen-terminal-cleanup-telemetry'
import {
  getLocalWorktreeScanGeneration,
  isLocalWorktreeScanGenerationCurrent
} from '../../../workspaces/catalog/local-worktree-scan-generation'
import { presence } from '../../../workspaces/cleanup/chat-history/folder-presence'

const TERMINAL_CONCURRENCY = 8

/** A live terminal whose workspace this host does not list; that alone does not prove it gone. */
export type UnknownWorkspaceTerminal = {
  ptyId: string
  worktreeId: string
  incarnationId: PtyIncarnationId | undefined
  rootPid: number | undefined
}

type UnknownWorkspaceTerminalsHost = {
  isProjectRegistered(repoId: string): boolean
  /** Still running, the same process, and filed under the same workspace. */
  isStillLive(terminal: UnknownWorkspaceTerminal): boolean
  /** Which of these workspaces of one project neither Git, the disk nor Orca knows any more. */
  provenRemoved(repoId: string, worktreeIds: readonly string[]): Promise<string[]>
  stop(ptyId: string): Promise<boolean>
  removedProjects: {
    /** Saved when a person removes a project, until none of its terminals is left. */
    recorded(): readonly string[]
    isBeingRemoved(repoId: string): boolean
    forget(repoId: string): void
  }
  /** Every local terminal; null when the answer cannot rule one out. */
  listLocalProcesses(): Promise<readonly PtyProcessInfo[] | null>
  isLiveAs(ptyId: string, incarnationId: string | undefined): boolean
}

type OutcomePtyIds = Record<UnseenTerminalCleanupOutcome, string[]>

const OUTCOMES_WORST_FIRST: UnseenTerminalCleanupOutcome[] = ['stop_failed', 'not_proven', 'ended']

/** Ends live terminals of removed workspaces and projects. Whatever is not proven keeps running and is logged. */
export class UnknownWorkspaceTerminals {
  private pending: Promise<void> = Promise.resolve()

  constructor(private readonly host: UnknownWorkspaceTerminalsHost) {}

  /** One pass at a time: the next one finds this one's terminals ended. */
  end(terminals: readonly UnknownWorkspaceTerminal[]): Promise<void> {
    if (terminals.length === 0 && this.host.removedProjects.recorded().length === 0) {
      return this.pending
    }
    this.pending = this.pending
      .then(() => this.endRemovedProjects())
      .then(() => this.endOnce(terminals))
      .catch((error: unknown) => {
        console.warn('[worktrees] checking terminals of unknown workspaces failed', error)
      })
    return this.pending
  }

  /** Only the saved record counts: a restored or another profile does not list the project either. */
  private async endRemovedProjects(): Promise<void> {
    const { host } = this
    const { recorded, isBeingRemoved, forget } = host.removedProjects
    const isRemoved = (id: string): boolean =>
      recorded().includes(id) && !isBeingRemoved(id) && !host.isProjectRegistered(id)
    for (const id of recorded()) {
      // The removal was called off, or the project came back.
      if (!isBeingRemoved(id) && host.isProjectRegistered(id)) {
        forget(id)
      }
    }
    if (!recorded().some(isRemoved)) {
      return
    }
    const processes = await host.listLocalProcesses().catch(() => null)
    if (!processes) {
      console.warn('[worktrees] could not list the terminals of removed projects', recorded())
      return
    }
    const byProject = Map.groupBy(processes, ({ id, worktreeId }) =>
      getRepoIdFromWorktreeId(workspaceOfPtyId(id) ?? worktreeId ?? '')
    )
    const ptyIds: OutcomePtyIds = { stop_failed: [], not_proven: [], ended: [] }
    for (const repoId of recorded().filter(isRemoved)) {
      const terminals = byProject.get(repoId)
      if (!terminals) {
        forget(repoId)
        continue
      }
      await mapWithConcurrency(terminals, TERMINAL_CONCURRENCY, async ({ id, incarnationId }) => {
        // The last look, with nothing awaited after it: the project may be back, or the shell new.
        if (isRemoved(repoId) && host.isLiveAs(id, incarnationId)) {
          ptyIds[(await host.stop(id)) ? 'ended' : 'stop_failed'].push(id)
        }
      })
    }
    reportOutcomes('project', ptyIds)
  }

  private async endOnce(terminals: readonly UnknownWorkspaceTerminal[]): Promise<void> {
    const ptyIds: OutcomePtyIds = { stop_failed: [], not_proven: [], ended: [] }
    const byRepo = Map.groupBy(
      terminals.filter((terminal) => this.host.isStillLive(terminal)),
      ({ worktreeId }) => getRepoIdFromWorktreeId(worktreeId)
    )
    for (const [repoId, group] of byRepo) {
      if (!this.host.isProjectRegistered(repoId)) {
        console.warn('[worktrees] left terminals of an unknown project running', repoId)
        continue
      }
      await this.endInProject(repoId, group, (outcome, ptyId) => ptyIds[outcome].push(ptyId))
    }
    reportOutcomes('workspace', ptyIds)
  }

  private async endInProject(
    repoId: string,
    terminals: readonly UnknownWorkspaceTerminal[],
    report: (outcome: UnseenTerminalCleanupOutcome, ptyId: string) => void
  ): Promise<void> {
    const generation = getLocalWorktreeScanGeneration(repoId)
    const checkoutGone = await mapWithConcurrency(
      terminals,
      TERMINAL_CONCURRENCY,
      isStartCheckoutRemoved
    )
    const candidates = terminals.filter((_, index) => checkoutGone[index])
    const removedIds = new Set(
      candidates.length > 0
        ? await this.host.provenRemoved(repoId, [
            ...new Set(candidates.map(({ worktreeId }) => worktreeId))
          ])
        : []
    )
    await mapWithConcurrency(terminals, TERMINAL_CONCURRENCY, async (terminal, index) => {
      // The last look, with nothing awaited after it: a project or worktree change outdates the proof.
      if (!this.host.isStillLive(terminal)) {
        return
      }
      const proven =
        checkoutGone[index] &&
        removedIds.has(terminal.worktreeId) &&
        isLocalWorktreeScanGenerationCurrent(repoId, generation)
      report(
        !proven ? 'not_proven' : (await this.host.stop(terminal.ptyId)) ? 'ended' : 'stop_failed',
        terminal.ptyId
      )
    })
  }
}

function reportOutcomes(missing: 'workspace' | 'project', ptyIds: OutcomePtyIds): void {
  const worst = OUTCOMES_WORST_FIRST.find((outcome) => ptyIds[outcome].length > 0)
  if (worst) {
    console.warn(`[worktrees] terminals whose ${missing} is not listed`, ptyIds)
    trackUnseenTerminalCleanup(missing, worst)
  }
}

/** Git's entry for the checkout this very process started in is gone, and its shell stands in no folder that still exists. */
async function isStartCheckoutRemoved({
  ptyId,
  worktreeId,
  incarnationId,
  rootPid
}: UnknownWorkspaceTerminal): Promise<boolean> {
  // A terminal moved to another workspace recorded the checkout of its first one.
  const startedIn = parsePtySessionId(ptyId).worktreeId
  if (!incarnationId || !startedIn || !worktreeIdsEqual(startedIn, worktreeId)) {
    return false
  }
  const read = await readTerminalHistoryMetaAsync(getDaemonHistoryDirPath(), ptyId)
  const checkout = read.status === 'readable' ? read.meta.checkout : undefined
  if (checkout?.incarnationId !== incarnationId || !(await isCheckoutEntryGone(checkout))) {
    return false
  }
  // `git worktree prune` also drops the entry of a checkout that was only moved by hand.
  const cwd = rootPid === undefined ? '' : await resolveProcessCwd(rootPid)
  return cwd === '' || (await presence(cwd)) === 'missing'
}
