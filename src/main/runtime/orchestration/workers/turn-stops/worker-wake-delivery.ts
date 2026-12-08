import { BACKGROUND_WAKE_SENDER } from '../../../../../shared/orchestration/mailbox/background-wake-sender'
import type { OrchestrationDb } from '../../db/orchestration-db'
import {
  readAgentSessionRecordStore,
  type AgentSessionRecordReader
} from '../../addressing/session-lineage/structured-session-lineage'
import type {
  ChatMailAdmitFacts,
  MailboxDeliveryHold
} from '../../mailbox/delivery-hold/mailbox-delivery-hold'
import { structuredSessionMailReach } from '../../mailbox/routing/structured-session-mail-address'
import { readStructuredMailAdmitFacts } from '../../mailbox/structured-pointer/structured-mailbox-pointer-host'
import { chatAssigneeSessionId } from '../lifecycle/chat-assignee'
import { dispatchReportMailbox } from '../reports/dispatch-report-mailbox'
import { escalateWorkerFailure } from '../reports/worker-failure-escalation'
import {
  relayWorkerMail,
  stopReportId,
  workerTurnStopDispatchId,
  type WorkerTurnStopDispatch,
  type WorkerTurnStopReportDeps
} from './worker-turn-stop-report'
import { redactFailure } from './worker-turn-stop-wording'

const COMMAND_LABEL_MAX_CHARS = 300

export type WorkerWakeUnreachableReason =
  | 'closed-chat'
  | 'usage-limit'
  | 'adopted-turn'
  | 'legacy-remote'
  | 'detached'
  | 'held'

export type WorkerWakeabilityCheck = (
  db: OrchestrationDb,
  target: WorkerTurnStopDispatch
) => Promise<WorkerWakeUnreachableReason | null>

export type WorkerWakeabilityProbeDeps = {
  readStore?: () => AgentSessionRecordReader | null
  readChatAdmit?: (sessionId: string) => Promise<ChatMailAdmitFacts | null>
  readTerminalHold?: (mailbox: string) => MailboxDeliveryHold | null
}

export type WorkerCommandWakeInput = {
  db: OrchestrationDb
  target: WorkerTurnStopDispatch
  from: string
  wakeMessageId: string
  dedupeKey: string
  trigger: 'command-ended' | 'deadline'
  commands?: readonly string[]
  subject: string
  body: string
  payload?: string
  skipIfUnread?: boolean
  isStillValid?: () => boolean
  deps: Pick<WorkerTurnStopReportDeps, 'notify' | 'checkWorkerWakeability'>
}

export type WorkerCommandWakeOutcome =
  | { outcome: 'woke-worker' }
  | { outcome: 'already-sent' }
  | { outcome: 'skipped-closed' }
  | { outcome: 'failed' }
  | { outcome: 'reported-lead'; reason: WorkerWakeUnreachableReason }

const UNREACHABLE_TEXT: Record<WorkerWakeUnreachableReason, string> = {
  'closed-chat': 'its chat was closed',
  'usage-limit': 'it hit its usage limit',
  'adopted-turn': 'its active turn cannot take mail while still running',
  'legacy-remote': 'it runs on a legacy paired-server attachment that cannot receive a local wake',
  detached: 'its session or terminal is detached',
  held: 'its mailbox is held'
}

export function formatWakeCommandList(
  commands: readonly string[] | undefined,
  fallback: string
): string {
  const sanitized = (commands ?? [])
    .map((c) => {
      const line = redactFailure(c).replace(/\s+/g, ' ').trim()
      return line.length > COMMAND_LABEL_MAX_CHARS
        ? `${line.slice(0, COMMAND_LABEL_MAX_CHARS - 1)}\u2026`
        : line
    })
    .filter((c) => c.length > 0)
  const named = sanitized[0] ? `\`${sanitized[0]}\`` : fallback
  return sanitized.length > 1 ? `${named} (and ${sanitized.length - 1} more)` : named
}

/** Classifies whether a worker can accept a wake now; null means wakeable. */
export function createWorkerWakeabilityCheck(
  deps: WorkerWakeabilityProbeDeps = {}
): WorkerWakeabilityCheck {
  const readStore = deps.readStore ?? readAgentSessionRecordStore
  const readChatAdmit = deps.readChatAdmit ?? readStructuredMailAdmitFacts
  return async (db, target) => {
    if (target.kind === 'remote') {
      return 'legacy-remote'
    }
    const { dispatch } = target
    const sessionId =
      dispatch.assignee_orca_session_id ?? chatAssigneeSessionId(dispatch.assignee_handle)
    if (sessionId) {
      const store = readStore()
      if (!store) {
        return null
      }
      const record = store.getRecord(sessionId)
      if (!record) {
        return store.isSessionUnreadable?.(sessionId) ? null : 'closed-chat'
      }
      const reach = structuredSessionMailReach(store, record, db)
      if (reach.kind === 'ended') {
        return reach.reason === 'closed' ? 'closed-chat' : 'detached'
      }
      const facts = reach.kind === 'reachable' ? await readChatAdmit(reach.session.sessionId) : null
      if (!facts) {
        return null
      }
      if (!facts.attached || !facts.fenced) {
        return 'detached'
      }
      if (facts.failedTurn?.usageLimit) {
        return 'usage-limit'
      }
      if (facts.failedTurn || facts.refusal) {
        return 'held'
      }
      return facts.turnBlocksMail ? 'adopted-turn' : null
    }
    const hold = deps.readTerminalHold?.(`dispatch:${dispatch.id}`) ?? null
    if (!hold || (hold.kind === 'asleep' && (hold.waking || hold.resuming))) {
      return null
    }
    return hold.kind === 'detached' ? 'detached' : 'held'
  }
}

function reportUnwakeableWorker(
  input: WorkerCommandWakeInput,
  reason: WorkerWakeUnreachableReason
): WorkerCommandWakeOutcome {
  const { db, target, deps } = input
  const dispatchId = workerTurnStopDispatchId(target)
  const id = stopReportId(dispatchId, `unwakeable:${input.dedupeKey}`)
  const payload = { dispatchId, handle: input.from, unwakeable: reason, trigger: input.trigger }
  const describe = (task: string) => {
    const cmd = formatWakeCommandList(input.commands, 'its running command')
    const why = UNREACHABLE_TEXT[reason]
    const event =
      input.trigger === 'command-ended'
        ? `Worker ${input.from}'s background command ${cmd} ended on task ${task}, but Orca could not wake it because ${why}.`
        : `Worker ${input.from}'s wait on ${cmd} reached 55 min on task ${task}, but Orca could not wake it because ${why}.`
    return {
      subject:
        input.trigger === 'command-ended'
          ? 'Worker could not be woken after its command ended'
          : 'Worker could not be woken at its command deadline',
      body: [
        event,
        'Nothing was stopped. Orca sends no further reminder for this wait.',
        `Check it with your Orca CLI's \`orchestration worker-read --dispatch ${dispatchId}\`, or stop it with \`orchestration worker-stop --dispatch ${dispatchId}\`.`
      ].join('\n')
    }
  }
  if (target.kind === 'remote') {
    relayWorkerMail(db, target.attachment, {
      id,
      from: input.from,
      ...describe(target.attachment.task_id),
      payload
    })
    return { outcome: 'reported-lead', reason }
  }
  const { dispatch } = target
  const sent = escalateWorkerFailure(
    db,
    dispatch,
    {
      id,
      from: input.from,
      mailbox: () => dispatchReportMailbox(db, dispatch),
      describe,
      payload: { taskId: dispatch.task_id, ...payload }
    },
    deps.notify
  )
  return sent === null && db.getMessageById(id) === undefined
    ? { outcome: 'failed' }
    : { outcome: 'reported-lead', reason }
}

/** Shared reliable worker-wake delivery for command completion and command deadlines. */
export async function deliverWorkerCommandWake(
  input: WorkerCommandWakeInput
): Promise<WorkerCommandWakeOutcome> {
  const { db, target, deps } = input
  if (target.kind === 'remote') {
    return reportUnwakeableWorker(input, 'legacy-remote')
  }
  let unreachable: WorkerWakeUnreachableReason | null = null
  if (deps.checkWorkerWakeability) {
    try {
      unreachable = await deps.checkWorkerWakeability(db, target)
    } catch (error) {
      console.warn('[orchestration] checking worker wakeability failed', target.dispatch.id, error)
    }
  }
  if (input.isStillValid && !input.isStillValid()) {
    return { outcome: 'skipped-closed' }
  }
  const status = db.getDispatchContextById(target.dispatch.id)?.status
  if (
    (status !== 'pending' && status !== 'dispatched') ||
    db.getWorkerDispatch(target.dispatch.id)?.state === 'starting' ||
    db.isWorkerStopRequested(target.dispatch.id)
  ) {
    return { outcome: 'skipped-closed' }
  }
  if (unreachable !== null) {
    return reportUnwakeableWorker(input, unreachable)
  }
  const to = `dispatch:${target.dispatch.id}`
  if (db.getMessageById(input.wakeMessageId) || (input.skipIfUnread && db.hasUnreadMessages(to))) {
    return { outcome: 'already-sent' }
  }
  try {
    const message = db.insertMessage({
      id: input.wakeMessageId,
      from: BACKGROUND_WAKE_SENDER,
      to,
      subject: input.subject,
      body: input.body,
      ...(input.payload !== undefined ? { payload: input.payload } : {}),
      runId: target.dispatch.run_id
    })
    deps.notify(message.to_handle, message.type)
    return { outcome: 'woke-worker' }
  } catch (error) {
    console.warn(
      '[orchestration] inserting a worker command wake failed',
      target.dispatch.id,
      error
    )
    return db.getMessageById(input.wakeMessageId) !== undefined
      ? { outcome: 'woke-worker' }
      : { outcome: 'failed' }
  }
}
