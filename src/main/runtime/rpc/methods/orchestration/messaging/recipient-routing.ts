import { selectBareRecipientOwner, runMismatch } from './recipient-owner-selection'
import { ownerRunReadableIn } from './recipient-owner-run-readable'
import type { LegacyAdoptedMailboxOwner } from '../../../../orchestration/db/runs/run-store'
import type { OrchestrationDb } from '../../../../orchestration/db/orchestration-db'
import { OrchestrationError } from '../../../../orchestration/orchestration-error'
import type { DispatchContextRow } from '../../../../orchestration/db/orchestration-records'
import type { OrcaRuntimeService } from '../../../../orca-runtime'
import { resolveOrchestrationParty } from '../../../../orchestration/addressing/orchestration-party'
import { isEquivalentPaneKey } from '../../../../orchestration/db/pane-key-match'
import type { OrchestrationCoordinatorKey } from '../../../../orchestration/addressing/orchestration-caller-identity'
import { ORCHESTRATION_CONTRACT_VERSION as CURRENT_CONTRACT_VERSION } from '../../../../../../shared/orchestration/orchestration-runtime-capabilities'
import { readAgentSessionRecordStore } from '../../../../orchestration/addressing/session-lineage/structured-session-lineage'
import {
  readSessionRecipient,
  refuseUndeliverableSessionRecipient,
  type TerminalAgentRecipient,
  type SessionRecipientRefusal
} from './session-recipient'
import { dispatchReadsMail } from '../../../../orchestration/db/dispatch-mailbox-selection'
import { unreadDispatchRefusal } from './unread-dispatch-refusal'
import { reportFollowUpAction } from '../../../../orchestration/workers/reports/report-follow-up-action'
import { formatReportFollowUpNext } from '../../../../../../shared/orchestration/mailbox/orchestration-report-follow-up'
import {
  legacyAttachedRecipient,
  refusedRecipient as refused,
  type LegacyAttachmentRefusal
} from './legacy-attachment-recipient-refusal'
import { isStructuredWorkerHandle } from '../../../../../../shared/orchestration/workers/structured-worker-handle'
import type { SendRecipientWarning } from './send-recipient-warning'
import type { OrchestrationPartyIdentity } from '#shared/orchestration/mailbox/orchestration-party-identity'

/** Reject settled or stopped Dispatch mailboxes: no active reader remains and check never reroutes their mail. Federation checks its own liveness. */
export function assertDispatchMailboxDeliverable(
  runtime: OrcaRuntimeService,
  db: OrchestrationDb,
  dispatchId: string
): void {
  const dispatch = db.dispatches.getDispatchContextById(dispatchId)
  const refusal = dispatch ? unreadDispatchRefusal(db, dispatch) : null
  if (!dispatch || !refusal) {
    return
  }
  const workerRun = currentDispatchAssigneeRun(runtime, db, dispatch)
  // The owning Run is usually the sender's own; only a Run the worker itself coordinates is its mailbox.
  if (workerRun && workerRun.id !== dispatch.run_id) {
    throw new OrchestrationError(
      'dispatch_inactive',
      `${refusal} Send to run:${workerRun.id} instead, or start a new Dispatch for follow-up work.`
    )
  }
  const followUp = reportFollowUpAction(db, dispatchId)
  throw new OrchestrationError(
    'dispatch_inactive',
    `${refusal}${
      followUp
        ? ` ${formatReportFollowUpNext(followUp)}${
            followUp.kind === 'send' && !followUp.active
              ? ' Only --type status, dispatch or handoff continues a worker; status is the default.'
              : ''
          }`
        : ''
    }`,
    followUp ? { followUp } : undefined
  )
}

// A saved pane alone cannot identify its occupant after reuse.
export function currentDispatchAssigneeRun(
  runtime: OrcaRuntimeService,
  db: OrchestrationDb,
  dispatch: DispatchContextRow
) {
  const key = dispatchAssigneeCoordinatorKey(
    dispatch,
    () => Boolean(db.federatedDispatches.getFederatedDispatch(dispatch.id)),
    (handle) => runtime.parts.records.getLiveTerminalPaneKey(handle),
    (handle) => runtime.parts.records.getTerminalProcessIncarnation(handle)
  )
  return !key
    ? undefined
    : key.orcaSessionId !== null
      ? db.runs.getCurrentRunForCoordinator(key)
      : key.paneKey
        ? db.runs.getCurrentRunForPane(key.paneKey)
        : undefined
}

export function dispatchAssigneeCoordinatorKey(
  dispatch: Pick<
    DispatchContextRow,
    | 'contract_version'
    | 'assignee_handle'
    | 'assignee_pane_key'
    | 'assignee_orca_session_id'
    | 'process_incarnation'
  >,
  federated: () => boolean,
  livePane: (handle: string) => string | null,
  process: (handle: string) => string | null
): OrchestrationCoordinatorKey | undefined {
  if (dispatch.contract_version !== CURRENT_CONTRACT_VERSION || federated()) {
    return undefined
  }
  if (dispatch.assignee_orca_session_id !== null) {
    return {
      terminalHandle: dispatch.assignee_handle,
      paneKey: null,
      orcaSessionId: dispatch.assignee_orca_session_id
    }
  }
  if (dispatch.assignee_handle === null) {
    return undefined
  }
  const paneKey = livePane(dispatch.assignee_handle)
  if (
    !paneKey ||
    (dispatch.assignee_pane_key && !isEquivalentPaneKey(dispatch.assignee_pane_key, paneKey)) ||
    (dispatch.process_incarnation !== null &&
      process(dispatch.assignee_handle) !== dispatch.process_incarnation)
  ) {
    return undefined
  }
  return { terminalHandle: dispatch.assignee_handle, paneKey, orcaSessionId: null }
}

type ResolvedRecipient = {
  to: string
  runId: string | undefined
  addressedParty?: OrchestrationPartyIdentity
  redirectedDispatchId?: string
  warning?: SendRecipientWarning
}

type RunBoundRecipient = Required<Omit<ResolvedRecipient, 'addressedParty'>> & { runId: string }

// Nested coordinators receive new mail where their current Run check waits.
export function resolveRunBoundDispatchRecipient(
  runtime: OrcaRuntimeService,
  db: OrchestrationDb,
  dispatchId: string,
  explicitRunId?: string
): RunBoundRecipient | undefined {
  const dispatch = db.dispatches.getDispatchContextById(dispatchId)
  if (!dispatch || !dispatchReadsMail(dispatch)) {
    return undefined
  }
  const boundRun = currentDispatchAssigneeRun(runtime, db, dispatch)
  return selectRunBoundDispatchRecipient(dispatch, boundRun, explicitRunId)
}

export function selectRunBoundDispatchRecipient(
  dispatch: Pick<DispatchContextRow, 'id' | 'run_id'>,
  boundRun: { id: string } | undefined,
  explicitRunId?: string
): RunBoundRecipient | undefined {
  if (!boundRun || boundRun.id === dispatch.run_id) {
    return undefined
  }
  const recipient = `dispatch:${dispatch.id}`
  // Naming the Dispatch's own Run is equivalent to omitting --run.
  const mismatch =
    explicitRunId === dispatch.run_id
      ? undefined
      : runMismatch(recipient, boundRun.id, explicitRunId)
  if (mismatch && !mismatch.ok) {
    throw new OrchestrationError(mismatch.code, mismatch.message)
  }
  return {
    to: `run:${boundRun.id}`,
    runId: boundRun.id,
    redirectedDispatchId: dispatch.id,
    warning: {
      code: 'recipient_run_bound_redirect',
      recipient,
      message: `${recipient} is assigned to a terminal that now coordinates Run ${boundRun.id}; queued for run:${boundRun.id}, the mailbox that terminal reads.`
    }
  }
}

// Replies share send routing; an unresolvable bare sender is refused rather than stored where nothing reads.
export function resolveReplyRecipient(params: {
  runtime: OrcaRuntimeService
  db: OrchestrationDb
  originalFrom: string
  originalRunId: string | undefined
  senderCoordinates?: (runId: string) => boolean
  terminalRecipient: TerminalAgentRecipient
  noSenderToRefuse?: true
}): ResolvedRecipient {
  const { runtime, db, originalFrom, originalRunId } = params
  const unchanged = { to: originalFrom, runId: originalRunId }
  if (originalFrom.startsWith('run:')) {
    return { to: originalFrom, runId: originalFrom.slice('run:'.length) }
  }
  if (originalFrom.startsWith('dispatch:')) {
    const dispatchId = originalFrom.slice('dispatch:'.length)
    // Federation owns its own recipient and liveness checks.
    if (db.federatedDispatches.getFederatedDispatch(dispatchId)) {
      return unchanged
    }
    assertDispatchMailboxDeliverable(runtime, db, dispatchId)
    return resolveRunBoundDispatchRecipient(runtime, db, dispatchId) ?? unchanged
  }
  const recipient = resolveBareOrchestrationRecipient({
    runtime,
    db,
    handle: originalFrom,
    senderRunId: originalRunId,
    senderCoordinates: params.senderCoordinates,
    terminalRecipient: params.terminalRecipient,
    noSenderToRefuse: params.noSenderToRefuse
  })
  if (!recipient.ok) {
    throw new OrchestrationError(recipient.code, `${recipient.message} No reply was sent.`, {
      effectsApplied: false
    })
  }
  // Keep runId unset for a hand-back or the reply would route back to its coordinator.
  const { to, runId, addressedParty, redirectedDispatchId, warning } = recipient
  return { to, runId, addressedParty, redirectedDispatchId, warning }
}

export type { SendRecipientWarning }

export type BareRecipientResolution =
  | (ResolvedRecipient & { ok: true })
  | {
      ok: false
      code:
        | 'terminal_not_found'
        | 'recipient_ambiguous'
        | 'recipient_run_mismatch'
        | SessionRecipientRefusal['code']
        | LegacyAttachmentRefusal['code']
      message: string
      warning: SendRecipientWarning
    }

export function resolveBareOrchestrationRecipient(params: {
  runtime: OrcaRuntimeService
  db: OrchestrationDb
  handle: string
  senderRunId?: string
  senderCoordinates?: (runId: string) => boolean
  explicitRunId?: string
  legacyAdoptedMailboxOwner?: LegacyAdoptedMailboxOwner | null
  /** `resolveTerminalAgentRecipient(handle)`, awaited first; omit only where the handle cannot
   *  name a terminal agent. */
  terminalRecipient?: TerminalAgentRecipient
  /** Mail coming home or a notice: refusing it tells nobody, so it still queues in the recipient's Run. */
  noSenderToRefuse?: true
}): BareRecipientResolution {
  const { runtime, db, terminalRecipient: terminal = null } = params
  const sessionStore = readAgentSessionRecordStore()
  const session = readSessionRecipient(params.handle, sessionStore, terminal)
  if (session && 'code' in session) {
    return refused(params.handle, session)
  }
  const party = resolveOrchestrationParty(session?.address ?? params.handle, db)
  const handle = party.address
  const paneKey =
    party.terminalHandle === null
      ? undefined
      : (runtime.parts.records.getLiveTerminalPaneKey(party.terminalHandle) ?? undefined)
  const dispatches = () => db.dispatchLookup.getActiveDispatchMailboxOwners(handle, paneKey)
  const resolution = selectBareRecipientOwner({
    ...params,
    handle,
    boundRuns: () =>
      party.orcaSessionId !== null
        ? db.runs.runsBoundToCoordinator(party)
        : paneKey
          ? db.runs.runsBoundToPane(paneKey)
          : [],
    dispatches,
    legacyAttachment: () => legacyAttachedRecipient(db, params, party.terminalHandle, paneKey),
    ownerRunIds: () =>
      db.runs.getRunMailboxOwnerIdsForHandle(handle, params.legacyAdoptedMailboxOwner),
    readsOwnMail: session
      ? party.terminalHandle === null
      : party.orcaSessionId === null && !isStructuredWorkerHandle(handle),
    ownerRunReadable: ownerRunReadableIn(db, sessionStore),
    fallback: () => {
      if (session) {
        const refusal = refuseUndeliverableSessionRecipient(session, sessionStore, db, terminal)
        return refusal
          ? refused(params.handle, refusal)
          : { ok: true, to: handle, runId: params.senderRunId }
      }

      if (paneKey) {
        return {
          ok: true,
          to: handle,
          runId: params.senderRunId,
          warning: {
            code: 'legacy_terminal_recipient',
            recipient: handle,
            message: `${handle} is a live terminal-only mailbox. Delivery is not durable after that terminal closes; prefer run:<id> or dispatch:<id>.`
          }
        }
      }

      const message = `Terminal ${handle} has no live pane or durable Run/Dispatch mailbox.`
      return {
        ok: false,
        code: 'terminal_not_found',
        message,
        warning: { code: 'recipient_unreachable', recipient: handle, message }
      }
    }
  })
  if (resolution.ok && resolution.to.startsWith('run:')) {
    return {
      ...resolution,
      addressedParty: { ...party, paneKey: party.paneKey ?? paneKey ?? null }
    }
  }
  if (resolution.ok || resolution.code !== 'recipient_run_mismatch') {
    return resolution
  }
  // A terminal can coordinate one Run and work a Dispatch in the named one; its mail follows that Dispatch.
  const worked = dispatches().filter((dispatch) => dispatch.run_id === params.explicitRunId)
  const runBound =
    worked.length === 1
      ? resolveRunBoundDispatchRecipient(runtime, db, worked[0].id, params.explicitRunId)
      : undefined
  return runBound ? { ok: true, ...runBound } : resolution
}
