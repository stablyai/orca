import type { SleepingAgentSessionRecord } from '#shared/agent-session/lifecycle/agent-session-resume'
import { worktreeIdsEqual } from '#shared/worktree/id'
import type { AgentResumeDeps } from '../agent-session/lifecycle/agent-resume-contract'
import type { RestoredPane } from '../terminal/recovery/restored-pane-start'
import { dropStrandedSleepRecords } from '../terminal/stop/worktree-sleep-resume-records'
import { workspaceWakePanes } from './projection/slept-workspace-wake'

/** Wakes a slept workspace: main resumes the panes it holds, and the window the rest. */
export class SleptWorkspaces {
  constructor(
    private readonly deps: Pick<
      AgentResumeDeps,
      'window' | 'host' | 'sessions' | 'restoredPanes' | 'workspaces'
    >
  ) {}

  /** The wake records this host keeps for one of its workspaces. */
  recordsFor(worktreeId: string): SleepingAgentSessionRecord[] {
    const { host, sessions } = this.deps
    const session = host.store?.getWorkspaceSession?.(sessions.sessionHostIdOf(worktreeId))
    return Object.values(session?.sleepingAgentSessionsByPaneKey ?? {}).filter(
      (record) => record.worktreeId === worktreeId
    )
  }

  /** Resume slept agents in their own panes and await every start; tabs closed in the meantime start nothing. */
  async resumeAgents(worktreeId: string): Promise<void> {
    const { restoredPanes } = this.deps
    const panes = workspaceWakePanes(this.shownRecords(worktreeId), worktreeId, (paneKey) =>
      restoredPanes.mainHoldsSleptPane(worktreeId, paneKey)
    )
    const started = await Promise.allSettled(
      panes.map((pane) => restoredPanes.ensureRestoredPaneStarted({ ...pane, passive: true }))
    )
    for (const result of started) {
      if (result.status === 'rejected') {
        console.warn('[runtime] slept agent resume failed', result.reason)
      }
    }
  }

  /** The window resumes only what main does not: panes in tabs whose layout main does not own. */
  wakeWindowAgents(worktreeId: string): void {
    const { window, restoredPanes } = this.deps
    const windowHoldsSome = Object.values(this.shownRecords(worktreeId) ?? {}).some(
      (record) =>
        worktreeIdsEqual(record.worktreeId, worktreeId) &&
        !restoredPanes.mainHoldsSleptPane(worktreeId, record.paneKey)
    )
    if (windowHoldsSome) {
      window.notifier?.resumeSleepingAgents?.(worktreeId)
    }
  }

  /** A phone's wake, queued: it waits out a sleep still running, and a delete cancels it. Never rejects. */
  queueWake(worktreeId: string): Promise<void> {
    return this.deps
      .workspaces()
      .workspaceSleep.wake(worktreeId)
      .catch((error: unknown) => console.warn('[runtime] sleeping agent wake failed', error))
  }

  /** The window opened a slept pane; main resumes it and the window attaches. */
  async resumePane(pane: RestoredPane, automatic?: boolean): Promise<boolean | 'removing'> {
    const passiveInRemovedTab = () =>
      pane.passive && this.deps.sessions.isRemovingTabWorkspace(pane.worktreeId, pane.tabId)
    if (!automatic && !passiveInRemovedTab()) {
      this.deps.workspaces().workspaceSleep.noteReopened(pane.worktreeId)
    }
    const resumed = await this.deps.workspaces().workspaceSleep.resumePane(pane, automatic)
    return !resumed && passiveInRemovedTab() ? 'removing' : resumed
  }

  /** The window settled agents whose tabs are gone, reopening any that still had work; these records are spent. */
  async retireStrandedRecords(worktreeId: string, paneKeys: readonly string[]): Promise<void> {
    const { sessions } = this.deps
    await sessions.commitWorkspaceSessionEdit(sessions.sessionHostIdOf(worktreeId), (session) =>
      dropStrandedSleepRecords(session, worktreeId, paneKeys)
    )
  }

  private shownRecords(worktreeId: string) {
    return this.deps.sessions.getWorkspaceSessionForWorktree(worktreeId)
      ?.sleepingAgentSessionsByPaneKey
  }
}
