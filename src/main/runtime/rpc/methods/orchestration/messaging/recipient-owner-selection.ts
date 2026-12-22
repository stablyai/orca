import type { DispatchContextRow, RunRow } from '../../../../orchestration/db/orchestration-records'
import { currentRunCoordinatorOrcaSessionId } from '../../../../orchestration/db/runs/run-coordinator-orca-session'
import type { BareRecipientResolution } from './recipient-routing'

/** Whether a former owner Run still has a coordinator other than the given chat. */
export function ownerRunHasReader(
  run:
    | Pick<
        RunRow,
        | 'coordinator_handle'
        | 'coordinator_pane_key'
        | 'coordinator_orca_session_id'
        | 'coordinator_orca_session_id_generation'
        | 'consumer_generation'
      >
    | undefined,
  chatSessionId: string | null
): boolean {
  if (!run) {
    return false
  }
  const reader = currentRunCoordinatorOrcaSessionId(run)
  return (
    run.coordinator_handle !== null ||
    run.coordinator_pane_key !== null ||
    (reader !== null && reader !== chatSessionId)
  )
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
  /** Whether a former owner Run still has a coordinator that reads its mailbox. */
  ownerRunReadable?: (runId: string) => boolean
  /** The handle is a chat: while `fallback` can reach it, its former Runs only get mail sent in them;
   *  once it cannot, only still-coordinated former Runs keep mail sent to their own Run. */
  chatRecipient: boolean
  /** Whether the sender coordinates the named Run. */
  senderCoordinates?: (runId: string) => boolean
  fallback: () => BareRecipientResolution
}): BareRecipientResolution {
  const { handle } = params
  const boundRuns = params.boundRuns()
  // A closed chat can still hold an active Run; refuse it like any other mail to that chat.
  const boundChatReach =
    params.chatRecipient && boundRuns.length > 0 ? params.fallback() : undefined
  const addressedRunId = params.explicitRunId ?? params.senderRunId
  const boundRun = boundRuns.find((run) => run.id === addressedRunId) ?? boundRuns[0]
  if (boundRun && !(boundChatReach && !boundChatReach.ok)) {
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
  const chatReach =
    boundChatReach ?? (owners.length > 0 && params.chatRecipient ? params.fallback() : undefined)
  const senderRunId = params.senderRunId
  // runId is cleared so trg_messages_route_coordinator_mail does not rewrite the row to run:<id>.
  const handBack =
    chatReach?.ok &&
    senderRunId !== undefined &&
    owners.includes(senderRunId) &&
    params.senderCoordinates?.(senderRunId)
      ? { ...chatReach, runId: undefined }
      : undefined
  let ownerRunIds: string[]
  if (chatReach?.ok) {
    ownerRunIds = owners.filter(
      (id) => id === params.explicitRunId || (id === senderRunId && !handBack)
    )
  } else if (chatReach) {
    ownerRunIds = owners.filter((id) => params.ownerRunReadable?.(id) ?? true)
    const targetReadable =
      (params.explicitRunId !== undefined && ownerRunIds.includes(params.explicitRunId)) ||
      (senderRunId !== undefined && ownerRunIds.includes(senderRunId))
    // Never move mail addressed to a filtered Run into a surviving former Run's mailbox.
    if (ownerRunIds.length !== owners.length && !targetReadable) {
      return chatReach
    }
  } else {
    ownerRunIds = owners
  }
  const selectedRunId = selectHistoricalRun(ownerRunIds, params)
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

  return handBack ?? chatReach ?? params.fallback()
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
