import {
  automationRunTurnEnded,
  isFinalAutomationRunStatus,
  type AutomationRun,
  type AutomationRunStatus
} from '../../../shared/automations/history/automation-run'
import { automationRunRecency } from '../../../shared/automations/history/automation-session-reuse'
import type { Automation } from '#shared/automations/automation-definition'
import {
  applyRunSessionTimers,
  closePreviousRunSessions,
  type RunSessionCloseDeps
} from './run-session-close'

export type RunTerminalRetentionDeps = Omit<RunSessionCloseDeps, 'now'> & {
  listRuns: (automationId?: string) => readonly AutomationRun[]
  /** A run's own chat, which runs on the same timers as a terminal. */
  ownsRunChat: (run: AutomationRun) => boolean
  /** Used, viewed, or unknown-use terminals belong to the user and must stay open. */
  terminalClientUse: (run: AutomationRun) => 'used' | 'unused' | 'unknown'
  /** True only while the pane holds this run's PTY and it has not exited. */
  runTerminalAlive: (run: AutomationRun) => boolean
  /** True while the workspace layout still binds the run's pane to its PTY, as a sleep does to resume. */
  runPaneKept: (run: AutomationRun) => boolean
  /** Require fresh proof that only an idle shell remains in the PTY. */
  shellAloneAtPrompt: (run: AutomationRun) => Promise<boolean>
  /** Close only this run's pane and PTY; preserve user-created splits. */
  closeRunTerminal: (run: AutomationRun) => Promise<boolean>
  runOwnsWorkspace: (run: AutomationRun) => boolean
  /** Preserve the resumable tab and other live terminals; return false if the sleep fails. */
  sleepRunWorkspace: (run: AutomationRun) => Promise<boolean>
  /** Clear terminal references while preserving status, error and output; keepPane clears only the PTY. */
  forgetRunTerminal: (run: AutomationRun, keepPane?: boolean) => Promise<void>
  /** Serialize retention with dispatch to protect reused panes. */
  inAutomationLane: <T>(automationId: string, operation: () => Promise<T>) => Promise<T>
  now?: () => number
}

const STARTING: ReadonlySet<AutomationRunStatus> = new Set(['pending', 'dispatching'])

export type RunTerminalRetention = {
  /** Apply each live run session's idle and waiting timers. */
  sweep: () => Promise<void>
  /** Call inside the automation's lane, before its new run launches. */
  closePreviousRuns: (automation: Automation, currentRunId: string) => Promise<number>
  /** Release unused terminals before an update, bypassing the timers. */
  drain: () => Promise<number>
}

type RetentionMode = 'timers' | 'drain'

export function createRunTerminalRetention(deps: RunTerminalRetentionDeps): RunTerminalRetention {
  const now = deps.now ?? Date.now
  const sessionDeps: RunSessionCloseDeps = { ...deps, now }
  let sweeping: Promise<void> | null = null

  /** Live, non-starting runs with their own pane or run chat, newest first; a reused pane counts
   *  once, for its newest run. */
  const liveRunsOf = async (automationId: string): Promise<AutomationRun[]> => {
    const ownedPaneKeys = new Set<string>()
    const live: AutomationRun[] = []
    const runs = deps
      .listRuns(automationId)
      .filter(
        (run) =>
          run.automationId === automationId &&
          // Slept panes must remain resumable after their PTY is released.
          ((Boolean(run.terminalPaneKey) && Boolean(run.terminalPtyId)) || deps.ownsRunChat(run)) &&
          !STARTING.has(run.status)
      )
      .toSorted((a, b) => automationRunRecency(b) - automationRunRecency(a))
    // A PTY a person typed in during any run stays theirs, whichever run reuses it now.
    const personalPtys = new Set(
      runs.filter((run) => run.session?.phase === 'interactive').map((run) => run.terminalPtyId)
    )
    for (const run of runs) {
      if (!deps.runTerminalAlive(run)) {
        // A run chat's closed tab ends its session even while its agent still works on the turn.
        if (isFinalAutomationRunStatus(run.status) || deps.ownsRunChat(run)) {
          // A slept pane stays resumable from its keys; a closed one leaves nothing to open.
          await deps.forgetRunTerminal(run, deps.runPaneKept(run)).catch((error: unknown) => {
            console.error('[automations] could not clear a closed run terminal:', error)
          })
        }
        continue
      }
      // The newest run controls a reused pane; older runs retain their links until it closes.
      const key = run.terminalPaneKey ?? run.chatSessionId ?? run.id
      if (!ownedPaneKeys.has(key) && !(run.terminalPtyId && personalPtys.has(run.terminalPtyId))) {
        ownedPaneKeys.add(key)
        live.push(run)
      }
    }
    return live
  }

  /** Before an update: release every unused terminal now, as before, without timers. */
  const drainRun = async (run: AutomationRun): Promise<boolean> => {
    // A run chat holds no process once its turn ends: its timers close it.
    if (!run.terminalPaneKey || deps.terminalClientUse(run) !== 'unused') {
      return false
    }
    if (
      !(automationRunTurnEnded(run) && !deps.runPaneHoldsLiveWork(run)) &&
      !(await deps.shellAloneAtPrompt(run))
    ) {
      return false
    }
    // A user may open the terminal while the shell probe is pending.
    if (deps.terminalClientUse(run) !== 'unused') {
      return false
    }
    // Closing a finished run's own workspace would lose its resumable session.
    if (automationRunTurnEnded(run) && deps.runOwnsWorkspace(run)) {
      return deps.sleepRunWorkspace(run)
    }
    // An unconfirmed stop stays tracked so the next sweep stops it again.
    if (!(await deps.closeRunTerminal(run))) {
      return false
    }
    await deps.forgetRunTerminal(run)
    return true
  }

  const sweepAutomation = async (automationId: string, mode: RetentionMode): Promise<number> => {
    let releasedCount = 0
    for (const run of await liveRunsOf(automationId)) {
      try {
        const released =
          mode === 'drain' ? await drainRun(run) : await applyRunSessionTimers(sessionDeps, run)
        releasedCount += released ? 1 : 0
      } catch (error) {
        console.error('[automations] could not close a run terminal:', error)
      }
    }
    return releasedCount
  }

  const sweepOnce = async (mode: RetentionMode): Promise<number> => {
    let releasedCount = 0
    for (const automationId of new Set(deps.listRuns().map((run) => run.automationId))) {
      releasedCount += await deps.inAutomationLane(automationId, () =>
        sweepAutomation(automationId, mode)
      )
    }
    return releasedCount
  }

  const sweep = (): Promise<void> => {
    sweeping ??= sweepOnce('timers')
      .then(() => {})
      .finally(() => {
        sweeping = null
      })
    return sweeping
  }

  const drain = async (): Promise<number> => {
    // Avoid closing a terminal twice during an active sweep.
    await sweeping?.catch(() => {})
    return sweepOnce('drain')
  }

  const closePreviousRuns = async (automation: Automation, currentRunId: string) =>
    closePreviousRunSessions(
      sessionDeps,
      automation,
      (await liveRunsOf(automation.id)).filter((run) => run.id !== currentRunId)
    )

  return { sweep, drain, closePreviousRuns }
}
