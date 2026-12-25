import type { RuntimeStore } from '../../construction/runtime-store-contract'
import type {
  RuntimePtyWorktreeRecord,
  RuntimeLeafRecord
} from '../records/runtime-terminal-state-records'
import type { WorktreeTerminalLeases } from './worktree-terminal-leases'
import type { WorktreeTerminalInventory } from './worktree-terminal-inventory'
import type { ProjectTerminalSpawnAdmission } from './project-terminal-spawn-admission'
import type { WorktreeTerminalStops } from './worktree-terminal-stop'
import type { RuntimeBrowserPageRegistry } from '../../browser/client-pages/runtime-browser-page-registry'
import type { StructuredWorktreeSweepRuntime } from '../../workspaces/removal/structured-session-worktree-teardown'
import type { Repo } from '#shared/repository/repo-types'
import { listFailedAgentLaunchWorktreeIds } from '../../../agent-launch/agent-launch-pane-attachment'
import { getRepoIdFromWorktreeId } from '#shared/worktree/id'
import { deleteRemovedOwnerBrowserProfile } from '../../browser-host/profiles/managed-browser-profile-removal'
import {
  getRepoSshConnectionId,
  getConnectionExecutionHostId,
  parseExecutionHostId,
  getRepoExecutionHostId
} from '#shared/execution-host/execution-host'

const PROJECT_INVENTORY_REFRESH_BUDGET_MS = 3_000

// Inside repo.rm's 15 s client timeout after the 10 s terminal budget.
const PROJECT_CHAT_CLOSE_FLOOR_MS = 3_000

/** The value, or null once the deadline passes first. */
async function raceDeadline<T>(value: Promise<T>, deadline: number | undefined): Promise<T | null> {
  if (deadline === undefined) {
    return await value
  }
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    return await Promise.race([
      value,
      new Promise<null>((resolve) => {
        timer = setTimeout(() => resolve(null), Math.max(0, deadline - Date.now()))
      })
    ])
  } finally {
    clearTimeout(timer)
  }
}

/** Distinct worktree ids of a project that still hold a pane or PTY on this host. */
export function listProjectTerminalWorktreeIds(
  repoId: string,
  leaves: ReadonlyMap<string, { worktreeId: string; ptyId: string | null }>,
  ptys: ReadonlyMap<string, { worktreeId: string }>
): string[] {
  const worktreeIds = new Set<string>()
  for (const leaf of leaves.values()) {
    if (leaf.ptyId && getRepoIdFromWorktreeId(leaf.worktreeId) === repoId) {
      worktreeIds.add(leaf.worktreeId)
    }
  }
  for (const pty of ptys.values()) {
    if (getRepoIdFromWorktreeId(pty.worktreeId) === repoId) {
      worktreeIds.add(pty.worktreeId)
    }
  }
  return [...worktreeIds]
}
export type ProjectTerminalStopHost = {
  getStore(): RuntimeStore | null
  getPtys(): ReadonlyMap<string, RuntimePtyWorktreeRecord>
  getLeaves(): ReadonlyMap<string, RuntimeLeafRecord>
  stopTerminalsForWorktree: WorktreeTerminalStops['stop']
  getBrowserPages(): Pick<RuntimeBrowserPageRegistry, 'everyPage'>
  /** Workspaces holding an emulator or one of the agent browser's tabs. */
  listEdgeSessionWorktreeIds(): string[]
  releaseRemovedWorktreeHostSessions(worktreeId: string, entryPoint: 'project-removal'): void
  /** The runtime whose saved chat tabs a closed chat leaves. */
  chatTabs: StructuredWorktreeSweepRuntime
}
/** Stops everything a removed project still runs on this host: terminals, chats, browser pages and emulators. */
export class ProjectTerminalStop {
  constructor(
    private readonly host: ProjectTerminalStopHost,
    private readonly admission: ProjectTerminalSpawnAdmission,
    private readonly leases: WorktreeTerminalLeases,
    private readonly inventory: WorktreeTerminalInventory
  ) {}

  /** Stop all project terminals found on this host; client workspace lists can be unhydrated or hide them. */
  async stop(
    repo: Pick<Repo, 'id' | 'connectionId' | 'executionHostId'>,
    options: { deadline?: number; closeStructuredSessions?: boolean } = {}
  ): Promise<{ stopped: number }> {
    const { closeStructuredSessions, ...stopOptions } = options
    // Why alongside, with its own floor: a failed or budget-spent terminal stop must not skip the
    // chat closes, since their tabs are retired either way.
    const chats = closeStructuredSessions
      ? this.closeStructuredSessionsForProject(
          repo,
          options.deadline === undefined
            ? undefined
            : Math.max(options.deadline, Date.now() + PROJECT_CHAT_CLOSE_FLOOR_MS)
        ).catch((error: unknown) => {
          console.warn('[runtime] project agent session close failed', error)
        })
      : null
    let worktreeIds: readonly string[] = []
    try {
      const result = await this.stopProjectPtys(repo, stopOptions)
      worktreeIds = result.worktreeIds
      return { stopped: result.stopped }
    } finally {
      await chats
      if (closeStructuredSessions) {
        this.releaseProjectHostSessions(repo.id, worktreeIds)
      }
    }
  }

  /** Browser pages, emulators and failed-launch records of a removed project's workspaces on this host. */
  private releaseProjectHostSessions(repoId: string, knownWorktreeIds: readonly string[]): void {
    // Why: page records carry no host, so a surviving same-id row's pages are indistinguishable.
    if (this.rowsRunHere().some((row) => row.id === repoId)) {
      return
    }
    const sessionOwners = [
      ...this.host
        .getBrowserPages()
        .everyPage()
        .map((page) => page.workspaceId),
      ...listFailedAgentLaunchWorktreeIds(),
      ...this.host.listEdgeSessionWorktreeIds()
    ]
    const worktreeIds = new Set(
      [...knownWorktreeIds, ...sessionOwners].filter((id) => getRepoIdFromWorktreeId(id) === repoId)
    )
    for (const worktreeId of worktreeIds) {
      this.host.releaseRemovedWorktreeHostSessions(worktreeId, 'project-removal')
    }
    deleteRemovedOwnerBrowserProfile({ kind: 'repo', id: repoId })
  }

  private async stopProjectPtys(
    repo: Pick<Repo, 'id' | 'connectionId' | 'executionHostId'>,
    options: { deadline?: number }
  ): Promise<{ stopped: number; worktreeIds: readonly string[] }> {
    // Restarted daemon sessions can precede runtime records; bound refresh so it cannot consume known-PTY stop budgets.
    const refreshDeadline = Math.min(
      options.deadline ?? Infinity,
      Date.now() + PROJECT_INVENTORY_REFRESH_BUDGET_MS
    )
    const projectWorktreeIds = new Set<string>()
    const refresh = (async () => {
      const resolvedWorktrees = await this.inventory.resolvedWorktrees()
      for (const worktree of resolvedWorktrees) {
        if (worktree.repoId === repo.id) {
          projectWorktreeIds.add(worktree.id)
        }
      }
      await this.inventory.refresh(resolvedWorktrees, null, refreshDeadline)
    })().catch((error: unknown) => {
      console.warn('[runtime] project terminal inventory refresh failed', error)
    })
    await raceDeadline(refresh, refreshDeadline)
    // Why not the row's stamp: a `runtime:` stamp is how paired clients address a project that runs
    // here, natively or over its nested SSH connection.
    const fence = { resolvedConnectionId: getRepoSshConnectionId(repo) }
    this.admission.markRemoved(repo.id, getConnectionExecutionHostId(fence.resolvedConnectionId))
    if (this.projectSiblingSharesFence(repo)) {
      return { stopped: 0, worktreeIds: [] }
    }
    for (const id of listProjectTerminalWorktreeIds(
      repo.id,
      this.host.getLeaves(),
      this.host.getPtys()
    )) {
      projectWorktreeIds.add(id)
    }
    // Stop worktrees concurrently under one project deadline so slow siblings cannot starve each other.
    const stopWorktree = async (id: string): Promise<number> => {
      const opts = {
        list: 'every' as const,
        resolvedWorktreeId: id,
        ...fence,
        ...options,
        requestStopsPastDeadline: true
      }
      // Exclusive leases wait for spawns to register; deadline cancels queued waits, and overdue PTYs get stop requests only.
      const release = await this.leases.acquire(id, 'exclusive', options.deadline).catch(() => null)
      try {
        // Why raced: a provider's own exit wait can outlast the budget that keeps repo.rm answering.
        const result = await raceDeadline(
          this.host.stopTerminalsForWorktree(`id:${id}`, opts),
          options.deadline
        )
        return result?.stopped ?? 0
      } finally {
        release?.()
      }
    }
    // Why rounds: the inventory refresh may still add workspaces after its own budget gave up.
    const started = new Set<string>()
    const stops: PromiseSettledResult<number>[] = []
    for (;;) {
      const added = [...projectWorktreeIds].filter((id) => !started.has(id))
      if (added.length === 0) {
        break
      }
      for (const id of added) {
        started.add(id)
      }
      stops.push(...(await Promise.allSettled(added.map(stopWorktree))))
    }
    const failure = stops.find((stop) => stop.status === 'rejected')
    if (failure) {
      throw failure.reason
    }
    const stopped = stops.reduce(
      (total, stop) => total + (stop.status === 'fulfilled' ? stop.value : 0),
      0
    )
    return { stopped, worktreeIds: [...projectWorktreeIds] }
  }

  /**
   * Closes a removed project's native chats on this host and retires their chat tabs. They have
   * no PTY or pane, so the terminal sweep never reaches them. Best-effort: the project is gone.
   */
  private async closeStructuredSessionsForProject(
    repo: Pick<Repo, 'id' | 'connectionId' | 'executionHostId'>,
    deadline: number | undefined
  ): Promise<void> {
    if (this.projectSiblingSharesFence(repo)) {
      return
    }
    const {
      closeStructuredSessionsForWorktree,
      createStructuredSweepProgress,
      listStructuredSessionsForProject,
      retireStructuredSessionTabsForWorktree,
      unclosedStructuredSessions
    } = await import('../../workspaces/removal/structured-session-worktree-teardown')
    const { members, live } = listStructuredSessionsForProject(repo.id, {
      resolvedConnectionId: getRepoSshConnectionId(repo)
    })
    const progress = createStructuredSweepProgress(live)
    await raceDeadline(
      closeStructuredSessionsForWorktree(progress, deadline ?? Infinity, {
        runtime: this.host.chatTabs
      }),
      deadline
    )
    const liveIds = new Set(live.map((session) => session.sessionId))
    await retireStructuredSessionTabsForWorktree(
      [
        ...members.filter((session) => !liveIds.has(session.sessionId)),
        ...unclosedStructuredSessions(progress)
      ],
      this.host.chatTabs,
      members
    )
  }

  /** A paired server's row is residue here: its sessions run on that server, never in this process. */
  private rowsRunHere(): Repo[] {
    return (this.host.getStore()?.getRepos?.() ?? []).filter(
      (row) => parseExecutionHostId(getRepoExecutionHostId(row))?.kind !== 'runtime'
    )
  }

  /** A same-id sibling row with the same fence owns sessions this host cannot tell apart. */
  private projectSiblingSharesFence(
    repo: Pick<Repo, 'id' | 'connectionId' | 'executionHostId'>
  ): boolean {
    const connectionId = getRepoSshConnectionId(repo)
    return this.rowsRunHere().some(
      (row) =>
        row.id === repo.id &&
        getRepoExecutionHostId(row) !== getRepoExecutionHostId(repo) &&
        getRepoSshConnectionId(row) === connectionId
    )
  }
}
