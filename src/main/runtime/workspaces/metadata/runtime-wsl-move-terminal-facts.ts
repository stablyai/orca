import type { WslMoveLiveTerminal } from '../../../persistence/moving-wsl-projects/quiescence/wsl-move-gate-facts'
import type { RuntimePtyWorktreeRecord } from '../../terminal/records/runtime-terminal-state-records'
import type { MainSurfacePublisher } from '../../terminal/surface/main-terminal-surface-publisher'
import { parsePaneKey } from '#shared/workspace-layout/stable-pane-id'
import type { ResolvedWorktree } from '../catalog/runtime-worktree-path-identity'
import type { WorktreeTerminalLeases } from '../../terminal/stop/worktree-terminal-leases'
import { PTY_CONTROLLER_LIST_TIMEOUT_MS } from '../../terminal/lifecycle/pty-controller-inventory-budget'

// Longer than the 5 s a distro goes unconfirmed after one of its panes exits (WSL_STOP_CONFIRM_MS).
const AFTER_SLEEP_CENSUS_WAIT_MS = 10_000
const AFTER_SLEEP_CENSUS_RETRY_MS = 250
// Covers a distro's cold boot; after it, a shell that isn't there won't come by waiting.
const SHELL_START_MS = 60_000

export type RuntimeWslMoveTerminalHost = {
  getPty(ptyId: string): RuntimePtyWorktreeRecord | undefined
  paneKeyOf(pty: RuntimePtyWorktreeRecord): string | null
  /** Null for a process this run only attached to. */
  processStartedAt(pty: RuntimePtyWorktreeRecord): number | null
  surfaces(): Pick<MainSurfacePublisher, 'ownsWorkspace' | 'surfaces' | 'windowListsTab'>
  getResolvedWorktrees(): Promise<Map<string, ResolvedWorktree>>
  /** Null when the daemon's listing failed. */
  refreshPtyRecords(worktrees: ResolvedWorktree[], deadline: number): Promise<Set<string> | null>
  getLiveLocalPtyIds(workspaceId: string): Set<string>
  localSleep: () => Pick<
    WorktreeTerminalLeases,
    'localSleepGeneration' | 'forgetLocalSleep' | 'lateSleepEnds'
  >
}

export class RuntimeWslMoveTerminalFacts {
  constructor(private readonly host: RuntimeWslMoveTerminalHost) {}

  /** The pane a live terminal shows, including one the window has not reopened since a relaunch. */
  paneKeyForPty(ptyId: string): string | null {
    const pty = this.host.getPty(ptyId)
    return pty ? this.host.paneKeyOf(pty) : null
  }

  /** Its process is young enough that a slow distro may not have its shell up yet. */
  isStarting(ptyId: string): boolean {
    const pty = this.host.getPty(ptyId)
    const startedAt = pty ? this.host.processStartedAt(pty) : null
    return startedAt !== null && Date.now() - startedAt < SHELL_START_MS
  }

  /** Main's layout holds every window's tabs in a workspace it owns; elsewhere it can't tell. */
  hasNoTab(ptyId: string, paneKey: string): boolean {
    const pty = this.host.getPty(ptyId)
    const pane = parsePaneKey(paneKey)
    const main = this.host.surfaces()
    return (
      pty !== undefined &&
      pane !== null &&
      main.ownsWorkspace(pty.worktreeId) &&
      this.host.paneKeyOf(pty) === null &&
      // A window can know a new tab before main's layout does.
      !main.windowListsTab(pane.tabId) &&
      !main.surfaces().leaves.some(({ leafId }) => leafId === pane.leafId)
    )
  }

  /**
   * Records the daemon's running sessions before a move's gate reads them: after a relaunch the
   * window restores panes before they attach, and without this a busy one would go unseen. False
   * when the census failed or did not finish within the inventory's own list budget; the worktree
   * read is inside that bound too, so nothing here can hold a move.
   */
  async refresh(): Promise<boolean> {
    const deadline = Date.now() + PTY_CONTROLLER_LIST_TIMEOUT_MS
    const census = (async () => {
      const worktrees = [...(await this.host.getResolvedWorktrees()).values()]
      return (await this.host.refreshPtyRecords(worktrees, deadline)) !== null
    })().catch(() => false)
    let timer: ReturnType<typeof setTimeout> | undefined
    const late = new Promise<false>((resolve) => {
      timer = setTimeout(() => resolve(false), Math.max(0, deadline - Date.now()))
    })
    try {
      return await Promise.race([census, late])
    } finally {
      clearTimeout(timer)
    }
  }

  /**
   * The census right after a Sleep. A WSL pane that just exited holds up its projects' worktree
   * read, and an exit landing mid-listing voids it, so a failed one is read again for a while.
   */
  async refreshAfterSleep(): Promise<boolean> {
    const giveUpAt = Date.now() + AFTER_SLEEP_CENSUS_WAIT_MS
    while (!(await this.refresh())) {
      if (Date.now() >= giveUpAt) {
        return false
      }
      await new Promise((resolve) => setTimeout(resolve, AFTER_SLEEP_CENSUS_RETRY_MS))
    }
    return true
  }

  /** Names the workspace's current sleep on this computer; undefined while it is awake. */
  sleepGeneration(workspaceId: string): number | undefined {
    return this.host.localSleep().localSleepGeneration(workspaceId)
  }

  lateSleepEnds(workspaceId: string): number {
    return this.host.localSleep().lateSleepEnds(workspaceId)
  }

  /** Chats stay on this computer after a move: the pause's sleep would keep their continue off. */
  forgetSleep(workspaceId: string, generation: number | undefined): void {
    if (generation !== undefined && this.sleepGeneration(workspaceId) === generation) {
      this.host.localSleep().forgetLocalSleep(workspaceId)
    }
  }

  /** This desktop's live terminals in the workspaces, for a WSL move's gate and pause. */
  list(workspaceIds: readonly string[]): WslMoveLiveTerminal[] {
    const terminals = new Map<string, WslMoveLiveTerminal>()
    for (const workspaceId of workspaceIds) {
      for (const ptyId of this.host.getLiveLocalPtyIds(workspaceId)) {
        const pty = this.host.getPty(ptyId)
        terminals.set(ptyId, {
          ptyId,
          workspaceId,
          paneKey: pty ? this.host.paneKeyOf(pty) : null,
          shellPaneKey: pty?.spawnPaneKey ?? null,
          wslDistro: pty?.wslDistro ?? null,
          foregroundAgent: pty?.foregroundAgent ?? null
        })
      }
    }
    return [...terminals.values()]
  }
}
