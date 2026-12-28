import type { TerminalNotificationBinding } from '@/attention/notification-subject-owner'
import { useAppStore } from '@/store/index'
import type { AgentType } from '#shared/agent-status/contracts/agent-status-types'
import type { TerminalCommandRun } from '#shared/notifications/long-running-command'
import { isProgramStatusRow } from '#shared/program-status/program-status-row'
import { dispatchTerminalNotification } from './dispatch-terminal-notification'

/** Shell status for a Ctrl+C: the person stopped it themselves. */
const SIGINT_EXIT_CODE = 130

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
  const hookRow = state.agentStatusByPaneKey.get(binding.paneKey)
  // A row mirrored from a paired host carries that host's clock, like the run's start; any other row carries ours.
  const startedAt =
    hookRow?.mirroredEvidenceReceivedAt === undefined ? Date.now() - run.durationMs : run.startedAt
  if (
    run.alternateScreen ||
    run.agent ||
    typedAgent ||
    state.paneForegroundAgentByPaneKey[binding.paneKey]?.agent ||
    // An agent row (not an OSC 7501 program's) touched since the command started: an agent ran inside it.
    (hookRow && !isProgramStatusRow(hookRow) && hookRow.updatedAt >= startedAt) ||
    exitCode === SIGINT_EXIT_CODE ||
    run.durationMs < settings.longRunningCommandSeconds * 1000
  ) {
    return
  }
  dispatchTerminalNotification(worktreeId, {
    ...binding,
    source: 'long-running-command',
    // Own key: the keyless worktree cooldown would let this notice swallow a bell or agent alert.
    attentionKey: `long-running-command:${binding.paneKey}:${run.startedAt}`,
    commandExitCode: exitCode,
    commandDurationMs: run.durationMs
  })
}
