import type { AgentStatusIpcPayload } from '#shared/agent-status/contracts/agent-status-ipc-payload'
import type { PaneAgentsPart } from '../../../agent-session/status/pane-agents-part'
import type { RuntimePtyWorktreeRecord } from '../../../terminal/records/runtime-terminal-state-records'
import type { LaunchedAgentExitRuntime } from '../../../terminal/wait/launched-agent-exit-watch'
import type { LaunchedAgentForeground } from '../../../terminal/wait/launched-agent-foreground-verdict'
import type { OrchestrationDb } from '../../db/orchestration-db'
import { MailWakeAttempts } from './mail-wake-attempts'
import { MailWakeInvocations } from './mail-wake-invocations'
import type { SleptMailRecord } from './mail-wake-obligation'

export type MailWakeLaunchesHost = {
  getDb(): OrchestrationDb | null
  getPty(paneKey: string): RuntimePtyWorktreeRecord | null
  isGraphReady(): boolean
  readonly processes: LaunchedAgentExitRuntime & {
    parts: { agents: Pick<PaneAgentsPart, 'launchedAgentHostProvesAgent'> }
    readStartedAt(ptyId: string, incarnationId: string): number | null
  }
  readAgentRows(paneKey: string): readonly AgentStatusIpcPayload[]
  /** The attempt's agent runs: its mail counts as delivered to it. */
  confirmed(record: SleptMailRecord): void
  settled(paneKey: string): void
}

/** The processes mail wakes started, from the claim until each proves its agent runs or is lost. */
export class MailWakeLaunches {
  private readonly invocations = new MailWakeInvocations()
  /** A mail wake's temporary custody; saved sleep records never hold it. */
  readonly attempts: MailWakeAttempts

  constructor(private readonly host: MailWakeLaunchesHost) {
    this.attempts = new MailWakeAttempts({
      db: () => host.getDb(),
      pty: (paneKey) => host.getPty(paneKey)
    })
  }

  /** Resolves true once this record's process confirms, false when the signal aborts first. */
  waitForConfirmation(record: SleptMailRecord, signal: AbortSignal): Promise<boolean> {
    return this.invocations.wait(record, signal)
  }

  ended(record: SleptMailRecord): boolean {
    return this.invocations.ended(record)
  }

  settle(record: SleptMailRecord): void {
    if (this.attempts.settle(record)) {
      this.invocations.release(record.mailWake?.id)
      this.host.settled(record.paneKey)
    }
  }

  /** The very process this record's wake launched is still up. */
  isRunning(record: SleptMailRecord): boolean {
    const attempt = record.mailWake?.attempt
    if (!attempt) {
      return false
    }
    const pty = this.host.getPty(record.paneKey)
    return (
      pty?.connected === true &&
      pty.ptyId === attempt.ptyId &&
      pty.incarnationId === attempt.incarnationId &&
      pty.launchToken === attempt.launchToken &&
      pty.launchIncarnationId === attempt.incarnationId &&
      pty.worktreeId === record.worktreeId &&
      pty.connectionId === (record.connectionId ?? null) &&
      this.host.processes.readStartedAt(attempt.ptyId, attempt.incarnationId) !== null
    )
  }

  /** What a running attempt's terminal shows in front; null when nothing it launched is up. */
  readForeground(record: SleptMailRecord): Promise<LaunchedAgentForeground> | null {
    const attempt = record.mailWake?.attempt
    return attempt && this.isRunning(record)
      ? this.host.processes.parts.agents.readLaunchedAgentForeground(attempt.ptyId, record.agent)
      : null
  }

  isPaneConnected(paneKey: string): boolean {
    return this.host.getPty(paneKey)?.connected === true
  }

  /** Re-checks one pane's attempt, or every one: stamps its launch, then confirms or settles it. */
  check(paneKey?: string): void {
    const record = paneKey ? this.attempts.get(paneKey) : undefined
    for (const claimed of paneKey ? (record ? [record] : []) : this.attempts.records()) {
      const current = this.attempts.stampLaunch(claimed)
      const attempt = current.mailWake?.attempt
      if (!attempt) {
        continue
      }
      if (this.host.processes.readStartedAt(attempt.ptyId, attempt.incarnationId) !== null) {
        this.invocations.watch(current, this.host.processes)
      }
      const pty = this.host.getPty(current.paneKey)
      if (
        pty?.connected === true &&
        pty.worktreeId === current.worktreeId &&
        pty.connectionId === (current.connectionId ?? null) &&
        pty.incarnationId === attempt.incarnationId &&
        pty.launchToken === attempt.launchToken &&
        pty.launchIncarnationId === attempt.incarnationId &&
        this.invocations.observe(current, this.host.readAgentRows(current.paneKey), pty.ptyId)
      ) {
        this.confirm(current)
      } else if (this.isLost(current)) {
        this.settle(current)
      }
    }
  }

  private confirm(record: SleptMailRecord): void {
    this.invocations.confirm(record)
    this.host.confirmed(record)
    this.settle(record)
  }

  /** The process a wake launched is gone (once the window has restored its panes, a missing one
   *  counts too); its mail stays queued in the database for the agent's next run. */
  isLost(record: SleptMailRecord): boolean {
    const launch = record.mailWake?.attempt
    const pty = this.host.getPty(record.paneKey)
    return (
      !!launch &&
      (this.invocations.ended(record) ||
        (pty
          ? pty.connected !== true || pty.launchToken !== launch.launchToken
          : this.host.isGraphReady()))
    )
  }

  /** Agents that report no hook until their first turn confirm by their launched process instead. */
  async probeForeground(paneKey: string, signal: AbortSignal): Promise<void> {
    const { processes } = this.host
    for (const delay of [1_000, 2_000, 4_000, 8_000, 12_000]) {
      await new Promise((resolve) => setTimeout(resolve, delay))
      const record = this.attempts.get(paneKey)
      const launched = record && this.attempts.stampLaunch(record)
      const launch = launched?.mailWake?.attempt
      const pty = this.host.getPty(paneKey)
      if (signal.aborted || !launched) {
        return
      }
      // Hosts that can't prove an agent from its process (Windows) wait for the agent's own report.
      if (launch && processes.parts.agents.launchedAgentHostProvesAgent(launch.ptyId) === false) {
        return
      }
      if (
        launch &&
        pty?.connected === true &&
        pty.ptyId === launch.ptyId &&
        pty.incarnationId === launch.incarnationId &&
        (await processes.parts.agents.readLaunchedAgentForeground(launch.ptyId, launched.agent)) ===
          'agent' &&
        !signal.aborted &&
        this.attempts.get(paneKey) === launched
      ) {
        this.confirm(launched)
        return
      }
    }
  }
}
