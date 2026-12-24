import type { DispatchContextRow } from '../../../../orchestration/db/orchestration-records'
import type { BareRecipientResolution } from './recipient-routing'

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
  /** The handle is a chat: while `fallback` can reach it, its former Runs only get mail sent in them. */
  chatRecipient: boolean
  /** The handle is a plain terminal: while `fallback` can reach it, a former Run's coordinator does too. */
  terminalRecipient?: boolean
  /** Whether the sender coordinates the named Run. */
  senderCoordinates?: (runId: string) => boolean
  fallback: () => BareRecipientResolution
}): BareRecipientResolution {
  const { handle } = params
  const boundRuns = params.boundRuns()
  const addressedRunId = params.explicitRunId ?? params.senderRunId
  const boundRun = boundRuns.find((run) => run.id === addressedRunId) ?? boundRuns[0]
  if (boundRun) {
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
    owners.length > 0 && (params.chatRecipient || params.terminalRecipient)
      ? params.fallback()
      : undefined
  const chatReach = params.chatRecipient ? directReach : undefined
  const senderRunId = params.senderRunId
  // runId is cleared so trg_messages_route_coordinator_mail does not rewrite the row to run:<id>.
  const handBack =
    directReach?.ok &&
    senderRunId !== undefined &&
    owners.includes(senderRunId) &&
    params.senderCoordinates?.(senderRunId)
      ? { ...directReach, runId: undefined }
      : undefined
  const ownerRunIds = chatReach?.ok
    ? owners.filter((id) => id === params.explicitRunId || (id === senderRunId && !handBack))
    : handBack && !params.explicitRunId
      ? []
      : owners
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
