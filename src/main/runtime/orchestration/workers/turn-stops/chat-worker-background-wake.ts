import { createHash } from 'node:crypto'
import type { AgentStatusIpcPayload } from '../../../../../shared/agent-status/contracts/agent-status-ipc-payload'
import { formatOrcaSessionAddress } from '../../../../../shared/agent-session/identity/orca-session-address'
import { structuredAgentRuntimeMetadata } from '../../../agent-session/installation/structured-agent-runtime-metadata'
import type { OrchestrationDb } from '../../db/orchestration-db'
import type { DispatchContextRow } from '../../db/orchestration-records'
import {
  workerTurnStopDispatchId,
  type WorkerTurnStopDispatch,
  type WorkerTurnStopReportDeps
} from './worker-turn-stop-report'
import { deliverWorkerCommandWake, type WorkerCommandWakeOutcome } from './worker-wake-delivery'

/** How long Orca waits for a best-effort self-waking agent to start its own turn after a
 *  background exit before falling back to waking it through its Dispatch mailbox. */
export const SELF_WAKE_FALLBACK_MS = 30_000

export type ChatBackgroundExitWake = 'guaranteed' | 'fallback' | 'none'

/** How `agentType`'s runtime definition handles background-task exits. */
export function chatBackgroundExitWake(agentType: string | undefined): ChatBackgroundExitWake {
  if (agentType === undefined) {
    return 'none'
  }
  return structuredAgentRuntimeMetadata(agentType)?.definition.wakesOnBackgroundExit ?? 'none'
}

/** Still idle on the turn end it waited from, which neither failed nor was cut: the held turn finished. */
export function heldTurnFinished(row: AgentStatusIpcPayload | null, since: number): boolean {
  const lead = row?.mainAgent
  return (
    row?.state === 'done' &&
    lead?.stateStartedAt === since &&
    (lead.outcome === undefined || lead.outcome === 'success')
  )
}

/** Its background tasks ended while the chat sat idle: wake that worker through its Dispatch
 *  mailbox (once per wait), or tell the lead right away if the worker cannot be woken. */
export function wakeWorkerAfterBackgroundExit(
  db: OrchestrationDb,
  target: WorkerTurnStopDispatch,
  from: string,
  wait: { since: number; commands?: readonly string[] },
  deps: Pick<WorkerTurnStopReportDeps, 'notify' | 'checkWorkerWakeability'>,
  isStillValid?: () => boolean
): WorkerCommandWakeOutcome | Promise<WorkerCommandWakeOutcome> {
  const dispatchId = workerTurnStopDispatchId(target)
  const wakeMessageId = `msg_bgwake_${createHash('sha256')
    .update(JSON.stringify([dispatchId, wait.since]))
    .digest('hex')
    .slice(0, 24)}`
  const commands = wait.commands?.length
    ? `\n\n${wait.commands.map((command) => `- ${command}`).join('\n')}`
    : ''
  return deliverWorkerCommandWake({
    db,
    target,
    from,
    wakeMessageId,
    dedupeKey: `bg-ended:${wait.since}`,
    trigger: 'command-ended',
    commands: wait.commands,
    subject: 'Your background task finished',
    body: `Orca: the background task you left running has ended.${commands}\n\nRead its output and continue your task; if the output can't be read any more, say so rather than guess what it printed. This is not coordinator mail; don't reply to it.`,
    skipIfUnread: true,
    isStillValid,
    deps
  })
}

/** Local-dispatch wrapper preserved for callers that already hold the Dispatch row. */
export function wakeChatWorkerAfterBackgroundExit(
  db: OrchestrationDb,
  dispatch: DispatchContextRow,
  wait: { since: number; commands?: readonly string[] },
  deps: Pick<WorkerTurnStopReportDeps, 'notify' | 'checkWorkerWakeability'>,
  isStillValid?: () => boolean
): WorkerCommandWakeOutcome | Promise<WorkerCommandWakeOutcome> {
  const from = dispatch.assignee_orca_session_id
    ? formatOrcaSessionAddress(dispatch.assignee_orca_session_id)
    : (dispatch.assignee_handle ?? `dispatch:${dispatch.id}`)
  return wakeWorkerAfterBackgroundExit(
    db,
    { kind: 'local', dispatch },
    from,
    wait,
    deps,
    isStillValid
  )
}

/** Runs `onCommitted` only once a sync/async wake outcome succeeds (or no longer needs delivery). */
export function finishBackgroundWake(
  wake: WorkerCommandWakeOutcome | Promise<WorkerCommandWakeOutcome>,
  label: string,
  onCommitted?: () => void
): void {
  const apply = (res: WorkerCommandWakeOutcome) => {
    if (res.outcome !== 'failed') {
      onCommitted?.()
    }
  }
  if (wake instanceof Promise) {
    void wake.then(apply, (error: unknown) => console.warn(label, error))
  } else {
    apply(wake)
  }
}
