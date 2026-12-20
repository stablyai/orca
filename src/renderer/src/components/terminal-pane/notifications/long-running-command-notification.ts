import {
  captureNotificationTransportOwner,
  type TerminalNotificationBinding
} from '@/attention/notification-subject-owner'
import { useAppStore } from '@/store/index'
import type { AgentType } from '../../../../../shared/agent-status/contracts/agent-status-types'
import {
  isLongRunningCommandNotice,
  type TerminalCommandRun
} from '../../../../../shared/notifications/long-running-command'
import { isProgramStatusRow } from '../../../../../shared/program-status/program-status-row'
import { dispatchTerminalNotification } from './dispatch-terminal-notification'
import type { ConnectPanePtySession } from '../pty-connection/connect-pane-pty-session'

/** Call before command-finished policy runs: it retires the agent evidence this reads. */
export function notifyLongRunningCommandFinished(
  worktreeId: string,
  binding: TerminalNotificationBinding & { paneKey: string },
  exitCode: number | null,
  run: TerminalCommandRun | undefined,
  /** An agent the person typed into this command, which no store row may name yet. */
  typedAgent?: AgentType | null
): void {
  const state = useAppStore.getState()
  const settings = state.settings?.notifications
  if (!run || !settings?.enabled || !settings.longRunningCommand) {
    return
  }
  // An agent row (not an OSC 7501 program's) touched since the command started means an agent ran inside it.
  const hookRow = state.agentStatusByPaneKey.get(binding.paneKey)
  const ranAgent =
    Boolean(typedAgent) ||
    (hookRow !== undefined &&
      !isProgramStatusRow(hookRow) &&
      hookRow.updatedAt >= Date.now() - run.durationMs) ||
    Boolean(state.paneForegroundAgentByPaneKey[binding.paneKey]?.agent)
  if (
    isLongRunningCommandNotice({
      run,
      exitCode,
      thresholdSeconds: settings.longRunningCommandSeconds,
      ranAgent
    })
  ) {
    dispatchTerminalNotification(worktreeId, {
      ...binding,
      source: 'long-running-command',
      // Own key: the keyless worktree cooldown would let this notice swallow a bell or agent alert.
      attentionKey: `long-running-command:${binding.paneKey}:${run.startedAt}`,
      commandExitCode: exitCode,
      commandDurationMs: run.durationMs
    })
  }
}

export function notifyPaneLongRunningCommandFinished(
  session: ConnectPanePtySession,
  exitCode: number | null,
  run: TerminalCommandRun | undefined
): void {
  notifyLongRunningCommandFinished(
    session.deps.worktreeId,
    {
      paneKey: session.cacheKey,
      ptyId: session.transport.getPtyId(),
      workspaceOwner: captureNotificationTransportOwner(session.transport)
    },
    exitCode,
    run,
    session.commandInferredPaneAgent
  )
}
