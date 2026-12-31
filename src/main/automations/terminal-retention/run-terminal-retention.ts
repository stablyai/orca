import {
  automationRunTurnEnded,
  isFinalAutomationRunStatus,
  type AutomationRun,
  type AutomationRunStatus
} from '../../../shared/automations/history/automation-run'
import { automationRunRecency } from '../../../shared/automations/history/automation-session-reuse'

export const RUN_TERMINAL_GRACE_MS = 10 * 60_000
export const RUN_TERMINALS_KEPT_PER_AUTOMATION = 3

export type RunTerminalRetentionDeps = {
  listRuns: (automationId?: string) => readonly AutomationRun[]
  /** Used, viewed, or unknown-use terminals belong to the user and must stay open. */
  terminalClientUse: (run: AutomationRun) => 'used' | 'unused' | 'unknown'
  /** True only while the pane holds this run's PTY and it has not exited. */
  runTerminalAlive: (run: AutomationRun) => boolean
  /** True while the workspace layout still binds the run's pane to its PTY, as a sleep does to resume. */
  runPaneKept: (run: AutomationRun) => boolean
  /** A run completes at its turn's end; shells it left, or the turn they wake, may still be working. */
  runPaneHoldsLiveWork: (run: AutomationRun) => boolean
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
  sweep: () => Promise<void>
  /** Release terminals before an update, bypassing grace and newest-run retention. */
  drain: () => Promise<number>
}

export function createRunTerminalRetention(deps: RunTerminalRetentionDeps): RunTerminalRetention {
  const now = deps.now ?? Date.now
  // Grace starts when the terminal first becomes a candidate.
  const firstSeenAt = new Map<string, number>()
  let sweeping: Promise<void> | null = null

  const forget = async (run: AutomationRun, keepPane = false): Promise<void> => {
    await deps.forgetRunTerminal(run, keepPane)
    firstSeenAt.delete(run.id)
  }

  const mayClose = async (run: AutomationRun, graceMs: number): Promise<boolean> => {
    if (now() - (firstSeenAt.get(run.id) ?? now()) < graceMs) {
      return false
    }
    if (deps.terminalClientUse(run) !== 'unused') {
      return false
    }
    return (
      (automationRunTurnEnded(run) && !deps.runPaneHoldsLiveWork(run)) ||
      (await deps.shellAloneAtPrompt(run))
    )
  }

  const sweepAutomation = async (
    automationId: string,
    policy: { keep: number; graceMs: number }
  ): Promise<number> => {
    let releasedCount = 0
    let kept = 0
    const ownedPaneKeys = new Set<string>()
    const runs = deps
      .listRuns(automationId)
      .filter(
        (run): run is PanedRun =>
          run.automationId === automationId &&
          Boolean(run.terminalPaneKey) &&
          // Slept panes must remain resumable after their PTY is released.
          Boolean(run.terminalPtyId) &&
          !STARTING.has(run.status)
      )
      .toSorted((a, b) => automationRunRecency(b) - automationRunRecency(a))
    for (const run of runs) {
      if (!firstSeenAt.has(run.id)) {
        firstSeenAt.set(run.id, now())
      }
      try {
        if (!deps.runTerminalAlive(run)) {
          if (isFinalAutomationRunStatus(run.status)) {
            // A slept pane stays resumable from its keys; a closed one leaves nothing to open.
            await forget(run, deps.runPaneKept(run))
          }
          continue
        }
        // The newest run controls a reused pane; older runs retain their links until it closes.
        if (ownedPaneKeys.has(run.terminalPaneKey)) {
          continue
        }
        ownedPaneKeys.add(run.terminalPaneKey)
        if (kept < policy.keep) {
          kept += 1
          continue
        }
        if (!(await mayClose(run, policy.graceMs))) {
          continue
        }
        // A user may open the terminal while the shell probe is pending.
        if (deps.terminalClientUse(run) !== 'unused') {
          continue
        }
        // Closing a finished run's own workspace would lose its resumable session.
        if (automationRunTurnEnded(run) && deps.runOwnsWorkspace(run)) {
          if (await deps.sleepRunWorkspace(run)) {
            firstSeenAt.delete(run.id)
            releasedCount += 1
          }
          continue
        }
        if (await deps.closeRunTerminal(run)) {
          releasedCount += 1
        }
        await forget(run)
      } catch (error) {
        console.error('[automations] could not close a run terminal:', error)
      }
    }
    return releasedCount
  }

  const sweepOnce = async (policy: { keep: number; graceMs: number }): Promise<number> => {
    let releasedCount = 0
    for (const automationId of new Set(deps.listRuns().map((run) => run.automationId))) {
      releasedCount += await deps.inAutomationLane(automationId, () =>
        sweepAutomation(automationId, policy)
      )
    }
    return releasedCount
  }

  const sweep = (): Promise<void> => {
    sweeping ??= sweepOnce({
      keep: RUN_TERMINALS_KEPT_PER_AUTOMATION,
      graceMs: RUN_TERMINAL_GRACE_MS
    })
      .then(() => {})
      .finally(() => {
        sweeping = null
      })
    return sweeping
  }

  const drain = async (): Promise<number> => {
    // Avoid closing a terminal twice during an active sweep.
    await sweeping?.catch(() => {})
    return sweepOnce({ keep: 0, graceMs: 0 })
  }

  return { sweep, drain }
}

type PanedRun = AutomationRun & { terminalPaneKey: string }
