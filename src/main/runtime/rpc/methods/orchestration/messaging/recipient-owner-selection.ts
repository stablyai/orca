import type { OrcaSessionId } from '../../../../../../shared/agent-session/identity/orca-session-address'
import { ORCHESTRATION_SESSION_CALLER_ERROR_CODES as CODES } from '../../../../../../shared/orchestration/orchestration-session-caller-codes'
import type { DispatchContextRow, RunRow } from '../../../../orchestration/db/orchestration-records'
import { currentRunCoordinatorOrcaSessionId } from '../../../../orchestration/db/runs/run-coordinator-orca-session'
import type { BareRecipientResolution } from './recipient-routing'

/** Whether someone reads the Run's mailbox now: a pane, or a chat that mail can still reach. */
export function ownerRunHasReader(
  run:
    | Pick<
        RunRow,
        | 'coordinator_pane_key'
        | 'coordinator_orca_session_id'
        | 'coordinator_orca_session_id_generation'
        | 'consumer_generation'
      >
    | undefined,
  chatReachable: (id: OrcaSessionId) => boolean
): boolean {
  if (!run) {
    return false
  }
  const chat = currentRunCoordinatorOrcaSessionId(run)
  return chat === null ? run.coordinator_pane_key !== null : chatReachable(chat)
}

/** Shared action order; supplied readers may be command queries or covered invocation-local facts. */
export function selectBareRecipientOwner(params: {
  handle: string
  senderRunId?: string
  explicitRunId?: string
  boundRuns: () => readonly { id: string }[]
  dispatches: () => Pick<DispatchContextRow, 'id' | 'run_id'>[]
  /** A refusal for a terminal another Orca's Task holds; local owners above still take precedence. */
  legacyAttachment?: () => BareRecipientResolution | undefined
  ownerRunIds: () => string[]
  /** A chat or plain terminal: while `fallback` can reach it, its former Runs only get mail sent in them. */
  readsOwnMail: boolean
  /** Whether anyone reads the named Run's mailbox now; asked only when the handle is a closed chat. */
  ownerRunReadable: (runId: string) => boolean
  /** Whether the sender coordinates the named Run. */
  senderCoordinates?: (runId: string) => boolean
  /** Routes a closed chat's mail to its Run even while nobody reads it. */
  noSenderToRefuse?: true
  fallback: () => BareRecipientResolution
}): BareRecipientResolution {
  const { handle } = params
  const boundRuns = params.boundRuns()
  const boundReach =
    boundRuns.length > 0 && params.readsOwnMail && !params.noSenderToRefuse
      ? params.fallback()
      : undefined
  if (boundReach?.ok === false && boundReach.chatMove) {
    return boundReach
  }
  const addressedRunId = params.explicitRunId ?? params.senderRunId
  const boundRun = boundRuns.find((run) => run.id === addressedRunId) ?? boundRuns[0]
  if (boundRun && !isNotLive(boundReach)) {
    const mismatch = runMismatch(handle, boundRun.id, params.explicitRunId)
    return mismatch ?? { ok: true, to: `run:${boundRun.id}`, runId: boundRun.id }
  }

  const dispatches = params.dispatches()
  const dispatch = selectDispatch(dispatches, params.explicitRunId)
  if (dispatches.length > 0 && !dispatch) {
    return ambiguous(
      handle,
      dispatches.map((candidate) => `dispatch:${candidate.id}`)
    )
  }
  if (dispatch) {
    const mismatch = runMismatch(handle, dispatch.run_id, params.explicitRunId)
    return mismatch ?? { ok: true, to: `dispatch:${dispatch.id}`, runId: dispatch.run_id }
  }

  const legacyAttachment = params.legacyAttachment?.()
  if (legacyAttachment) {
    return legacyAttachment
  }

  const owners = params.ownerRunIds()
  const directReach =
    boundReach ?? (owners.length > 0 && params.readsOwnMail ? params.fallback() : undefined)
  const senderRunId = params.senderRunId
  // runId is cleared so trg_messages_route_coordinator_mail does not rewrite the row to run:<id>.
  const handBack =
    directReach?.ok &&
    senderRunId !== undefined &&
    owners.includes(senderRunId) &&
    params.senderCoordinates?.(senderRunId)
      ? { ...directReach, runId: undefined }
      : undefined
  const ownerRunIds = directReach?.ok
    ? owners.filter((id) => (id === senderRunId ? !handBack : id === params.explicitRunId))
    : owners
  const selectedRunId = selectHistoricalRun(ownerRunIds, params)
  // Only the Run the mail is about may take it; one nobody reads would hold it silently.
  if (
    !params.noSenderToRefuse &&
    isNotLive(directReach) &&
    !(selectedRunId ? [selectedRunId] : ownerRunIds).every(params.ownerRunReadable)
  ) {
    return directReach
  }
  if (ownerRunIds.length > 0 && !selectedRunId) {
    return ambiguous(
      handle,
      ownerRunIds.map((runId) => `run:${runId}`)
    )
  }
  if (selectedRunId) {
    const mismatch = runMismatch(handle, selectedRunId, params.explicitRunId)
    return mismatch ?? { ok: true, to: `run:${selectedRunId}`, runId: selectedRunId }
  }

  return handBack ?? directReach ?? params.fallback()
}

function isNotLive(
  reach: BareRecipientResolution | undefined
): reach is Extract<BareRecipientResolution, { ok: false }> {
  return reach?.ok === false && (reach.code === CODES.notLive || reach.chatMove === true)
}

function selectDispatch<T extends Pick<DispatchContextRow, 'id' | 'run_id'>>(
  dispatches: T[],
  explicitRunId: string | undefined
): T | undefined {
  if (dispatches.length === 1) {
    return dispatches[0]
  }
  if (!explicitRunId) {
    return undefined
  }
  const matches = dispatches.filter((dispatch) => dispatch.run_id === explicitRunId)
  return matches.length === 1 ? matches[0] : undefined
}

function selectHistoricalRun(
  ownerRunIds: string[],
  params: { senderRunId?: string; explicitRunId?: string }
): string | undefined {
  if (params.explicitRunId && ownerRunIds.includes(params.explicitRunId)) {
    return params.explicitRunId
  }
  if (params.senderRunId && ownerRunIds.includes(params.senderRunId)) {
    return params.senderRunId
  }
  return ownerRunIds.length === 1 ? ownerRunIds[0] : undefined
}

function ambiguous(handle: string, addresses: string[]): BareRecipientResolution {
  const message = `${handle} resolves to multiple durable mailboxes (${addresses.join(', ')}). Use an explicit canonical address.`
  return {
    ok: false,
    code: 'recipient_ambiguous',
    message,
    warning: { code: 'recipient_ambiguous', recipient: handle, message }
  }
}

export function runMismatch(
  handle: string,
  resolvedRunId: string,
  explicitRunId: string | undefined
): BareRecipientResolution | undefined {
  if (!explicitRunId || explicitRunId === resolvedRunId) {
    return undefined
  }
  const message = `${handle} belongs to Run ${resolvedRunId}, not explicitly requested Run ${explicitRunId}.`
  return {
    ok: false,
    code: 'recipient_run_mismatch',
    message,
    warning: { code: 'recipient_run_mismatch', recipient: handle, message }
  }
}
