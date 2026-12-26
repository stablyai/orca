import type { AgentStatusIpcPayload } from '#shared/agent-status/contracts/agent-status-ipc-payload'
import { refusesPaneResume } from '../../agent-hooks/server/panes/pane-agent-identity'
import { canMoveReplacementCodexAccount } from '../../pty/host-env/codex-restart-runtime'
import { conversationLaunchStatement } from '../terminal/launch/launch-evidence'
import type { WindowLayoutCommand } from '../terminal/layout/runtime-layout-apply'
import type { RuntimePtyWorktreeRecord } from '../terminal/records/runtime-terminal-state-records'
import type { PaneRestarts, PaneRestartsDeps } from './pane-restarts-contract'
import { isPaneLocalHookRow } from './projection/hook-row-pane-resume-record'

type ReplacedPaneStop = NonNullable<ReturnType<PaneRestarts['replacedPaneStopOf']>>
type PreKillResume = NonNullable<ReplacedPaneStop['preKillResume']>

/** The stops that make way for a layout command's new terminal, and what each stopped pane restarts from. */
export class ReplacedPaneStops {
  /** Pre-kill restart facts per command, so a refused write leaves nothing behind. */
  private readonly factsByCommand = new WeakMap<WindowLayoutCommand, ReplacedPaneStop>()

  constructor(
    private readonly deps: Pick<
      PaneRestartsDeps,
      'host' | 'records' | 'sessions' | 'agents' | 'recovery'
    >
  ) {}

  get(command: WindowLayoutCommand): ReplacedPaneStop | undefined {
    return this.factsByCommand.get(command)
  }

  /** Call the result once with whether the stop landed. A Restart of a local terminal holds the
   *  pane's worker from the stop on, keyed to this process; a Codex one's replacement waits for its exit. */
  mark(command: WindowLayoutCommand, ptyId: string): (stopped: boolean) => void {
    const { records } = this.deps
    const pty = records.ptysById.get(ptyId)
    // 'replaced': a late exit must leave the pane for the start that replaces this terminal.
    const settleStop = records.intentionalPtyStops.mark(
      ptyId,
      'replaced',
      pty?.incarnationId ?? null
    )
    const restartedPaneKey = command.type === 'restartPane' ? command.paneKey : undefined
    // Local only, as a resuming replacement's exit holds its worker and Codex homes are this host's.
    const isLocal = pty?.connectionId === null
    const releaseWorker =
      isLocal && restartedPaneKey ? this.holdWorker(pty, restartedPaneKey) : undefined
    // Read before the kill, whose exit clears the pane's hook rows.
    const restartFacts =
      pty && restartedPaneKey !== undefined
        ? this.captureBeforeKill(pty, restartedPaneKey, isLocal)
        : undefined
    return (stopped) => {
      if (!stopped) {
        releaseWorker?.()
      } else if (restartFacts) {
        this.factsByCommand.set(command, restartFacts)
      }
      settleStop(stopped)
    }
  }

  private holdWorker(pty: RuntimePtyWorktreeRecord, paneKey: string) {
    return pty.incarnationId
      ? this.deps.recovery().holdWorkerAcrossRestart(pty, pty.incarnationId, paneKey)
      : undefined
  }

  private captureBeforeKill(
    pty: RuntimePtyWorktreeRecord,
    paneKey: string,
    isLocalRestart: boolean
  ): ReplacedPaneStop | undefined {
    const { sessions, agents } = this.deps
    const saved = sessions.getWorkspaceSessionForWorktree(pty.worktreeId)
      ?.sleepingAgentSessionsByPaneKey?.[paneKey]
    const identity = agents.readPaneAgentIdentity(paneKey, saved)
    if (refusesPaneResume(identity)) {
      // Preserve refusal across PTY teardown so fallbackLaunchAgent cannot resurrect a user-ended agent.
      return { preKillResume: { refused: true } }
    }
    const movesCodexAccount =
      isLocalRestart && canMoveReplacementCodexAccount() && identity?.status.agentType === 'codex'
    const preKillResume = this.captureResume(pty, paneKey)
    if (!movesCodexAccount && !preKillResume) {
      return undefined
    }
    return {
      ...(movesCodexAccount ? { replacesCodexPtyId: pty.ptyId } : {}),
      ...(preKillResume ? { preKillResume } : {})
    }
  }

  private captureResume(pty: RuntimePtyWorktreeRecord, paneKey: string): PreKillResume | undefined {
    const rows = (this.deps.host.inputs.getAgentProviderSessionRowsForPane?.(paneKey) ?? []).filter(
      (row) =>
        !row.paneSleep &&
        row.providerSession !== undefined &&
        isPaneLocalHookRow(row, pty.worktreeId)
    )
    const latest = latestRow(rows)
    if (!latest) {
      return undefined
    }
    const { agentType: agent, providerSession } = latest
    const config = providerSession && conversationLaunchStatement(pty, latest)
    return config ? { rows, launchConfig: { agent, providerSession, config } } : { rows }
  }
}

function latestRow(rows: readonly AgentStatusIpcPayload[]): AgentStatusIpcPayload | null {
  return rows.reduce<AgentStatusIpcPayload | null>(
    (latest, row) => (!latest || row.receivedAt > latest.receivedAt ? row : latest),
    null
  )
}
