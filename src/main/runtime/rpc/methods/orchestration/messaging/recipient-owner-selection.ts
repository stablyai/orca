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
  /** Keyed O(1) membership check for `ownerRunIds()`, used to avoid enumerating history for gone-chat replies. */
  ownsRunId?: (runId: string) => boolean
  /** The handle is a chat: while `fallback` can reach it, its former Runs only get mail sent in them. */
  chatRecipient: boolean
  /** Reply routing: a gone chat never parks a reply in its retired or unrelated Runs. */
  forReply?: boolean
  /** Whether the sender coordinates the named Run. */
  senderCoordinates?: (runId: string) => boolean
  /** Whether the named Run currently has a non-null coordinator other than the gone chat. */
  hasOtherCoordinator?: (runId: string) => boolean
  fallback: () => BareRecipientResolution
}): BareRecipientResolution {
  const { handle } = params
  let cachedChatReach: BareRecipientResolution | undefined
  const getChatReach = (): BareRecipientResolution => (cachedChatReach ??= params.fallback())
  const boundRuns = params.boundRuns()
  const addressedRunId = params.explicitRunId ?? params.senderRunId
  const candidateBoundRun = boundRuns.find((run) => run.id === addressedRunId) ?? boundRuns[0]
  let boundRun: { id: string } | undefined = candidateBoundRun
  if (candidateBoundRun && params.forReply && params.chatRecipient) {
    const reach = getChatReach()
    if (!reach.ok) {
      boundRun =
        reach.code !== 'session_caller_unknown' &&
        candidateBoundRun.id === params.senderRunId &&
        !params.senderCoordinates?.(candidateBoundRun.id)
          ? candidateBoundRun
          : undefined
    }
  }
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

  const senderRunId = params.senderRunId
  // Gone-chat replies only ever consider `senderRunId`, so avoid enumerating all historical owners.
  if (params.forReply && params.chatRecipient) {
    const reach = getChatReach()
    if (!reach.ok) {
      const canFollowHandedOver =
        senderRunId !== undefined &&
        !params.senderCoordinates?.(senderRunId) &&
        (params.hasOtherCoordinator?.(senderRunId) ?? false) &&
        (params.ownsRunId
          ? params.ownsRunId(senderRunId)
          : params.ownerRunIds().includes(senderRunId))
      if (canFollowHandedOver) {
        const mismatch = runMismatch(handle, senderRunId, params.explicitRunId)
        return mismatch ?? { ok: true, to: `run:${senderRunId}`, runId: senderRunId }
      }
      return reach
    }
  }

  const owners = params.ownerRunIds()
  const chatReach = owners.length > 0 && params.chatRecipient ? getChatReach() : cachedChatReach
  // runId is cleared so trg_messages_route_coordinator_mail does not rewrite the row to run:<id>.
  const handBack =
    chatReach?.ok &&
    senderRunId !== undefined &&
    owners.includes(senderRunId) &&
    params.senderCoordinates?.(senderRunId)
      ? { ...chatReach, runId: undefined }
      : undefined
  const ownerRunIds = chatReach?.ok
    ? owners.filter((id) => id === params.explicitRunId || (id === senderRunId && !handBack))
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

export function runHasOtherCoordinator(
  run:
    | {
        legacy: number
        coordinator_pane_key: string | null
        coordinator_orca_session_id: string | null
      }
    | undefined,
  closedSessionId: string | undefined
): boolean {
  return Boolean(
    run &&
    run.legacy === 0 &&
    (run.coordinator_pane_key !== null ||
      (run.coordinator_orca_session_id !== null &&
        run.coordinator_orca_session_id !== closedSessionId))
  )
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
