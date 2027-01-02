import type { TerminalNotificationBinding } from '@/attention/notification-subject-owner'
import { useAppStore } from '@/store/index'
import type { AgentType } from '#shared/agent-status/contracts/agent-status-types'
import type { TerminalCommandRun } from '#shared/notifications/long-running-command'
import { isProgramStatusRow } from '#shared/program-status/program-status-row'
import { dispatchTerminalNotification } from './dispatch-terminal-notification'

/** Shell status for a Ctrl+C: the person stopped it themselves. */
const SIGINT_EXIT_CODE = 130

/** Where the same event also runs command-finished policy, call this first: that policy retires the agent evidence read here. */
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
  if (
    run.alternateScreen ||
    run.agent ||
    typedAgent ||
    state.paneForegroundAgentByPaneKey[binding.paneKey]?.agent ||
    // An agent row (not an OSC 7501 program's) touched since the command started: an agent ran inside it.
    // Not a paired host's copy: every title redates it, and the host already judged its own row (`run.agent`).
    (hookRow &&
      hookRow.mirroredEvidenceReceivedAt === undefined &&
      !isProgramStatusRow(hookRow) &&
      hookRow.updatedAt >= Date.now() - run.durationMs) ||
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
