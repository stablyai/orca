import { withTimeoutResult } from '../../../../shared/concurrency/promise-timeout-fallback'
import {
  isCodexAppServerRequestError,
  isCodexAppServerUnsupportedError
} from '../../app-server/codex-app-server-request-error'
import { readRecord } from '../../app-server/codex-item-field-readers'
import type { StructuredAgentSessionAdapter } from '../../../native-chat/agent-session-wire/providers/structured-agent-session-adapter'
import type { CodexSession } from '../session-lifecycle/codex-structured-session-state'
import { codexSessionCapabilities } from '../catalog/codex-structured-catalog-entry'
import { codexServiceTierOfFastMode } from '../catalog/codex-structured-session-options'

const TIER_ADMISSION_MS = 3000

export async function updateCodexTurnServiceTier(
  sessions: ReadonlyMap<string, CodexSession>,
  input: Parameters<NonNullable<StructuredAgentSessionAdapter['updateTurnServiceTier']>>[0]
): Promise<false | { rollback: () => Promise<void> }> {
  const session = sessions.get(input.sessionId)
  const { turnId } = input
  if (!session) {
    return false
  }
  const { connection, threadId, runningTier: previous } = session
  const previousTier =
    previous?.turnId === turnId
      ? previous.serviceTier
      : (session.appliedTurnOptions?.serviceTier ?? session.appliedTurnInputOptions?.serviceTier)
  const current = () =>
    sessions.get(input.sessionId) === session &&
    !session.ended &&
    session.connection === connection &&
    !connection.closed &&
    session.threadId === threadId &&
    session.fence === input.fence &&
    session.acquisitionGeneration === input.acquisitionGeneration &&
    session.activeTurnIds?.size === 1 &&
    session.activeTurnIds.has(turnId) &&
    !session.abortedTurnIds?.has(turnId)
  if (!previousTier || !current()) {
    return false
  }

  // Resolve only an actual legacy request against the running model. Ordinary queue scans
  // use the retained choice without visiting the catalog or copying it into the journal.
  const model = session.appliedTurnOptions?.model ?? session.reportedOptions?.model
  const serviceTier = input.legacyFast
    ? codexServiceTierOfFastMode(
        'true',
        codexSessionCapabilities(session).models.find((m) => m.id === model)
      )
    : input.serviceTier
  const apply = async (tier: string) => {
    try {
      const params = { threadId, turnId, serviceTier: tier }
      const reply = await connection.request('turn/settings/update', params)
      const { status } = readRecord(reply)
      return status === 'applied' || status === 'targetUnavailable' ? status : 'unknown'
    } catch (error) {
      return isCodexAppServerRequestError(error) || isCodexAppServerUnsupportedError(error)
        ? 'refused'
        : 'unknown'
    }
  }

  const pending = { turnId, serviceTier: null }
  const applied = {
    turnId,
    serviceTier,
    ...(input.legacyFast ? { fastServiceTier: serviceTier } : {})
  }
  session.runningTier = pending
  const stillPending = () => session.runningTier === pending && current()
  // Once admission has returned there may be no more writes to wake the queue.
  let background = false
  const confirmedPrevious = () => {
    session.runningTier = previous
    if (background) {
      input.onTierRestored?.()
    }
  }
  const restore = async () => {
    // Setting the same tier is idempotent. Give a lost acknowledgement or transient refusal
    // one retry, never carrying that retry to a different turn or connection.
    for (let attempt = 0; attempt < 2 && stillPending(); attempt++) {
      const result = await apply(previousTier)
      if (!stillPending() || result === 'targetUnavailable') {
        return
      }
      if (result === 'applied') {
        confirmedPrevious()
        return
      }
    }
  }
  // Bound admission separately so a late acknowledgement can still trigger compensation.
  const request = apply(serviceTier).then((status) => {
    if (status === 'unknown') {
      // The transport can time out after the server has already applied the change.
      background = true
      void restore()
    } else if (status !== 'applied' && stillPending()) {
      confirmedPrevious()
    }
    return status === 'applied'
  })
  const result = await withTimeoutResult(request, TIER_ADMISSION_MS)
  if (!result.ok) {
    background = true
    void request.then((changed) => (changed ? restore() : undefined))
    return false
  }
  if (!result.value || !stillPending()) {
    return false
  }
  session.runningTier = applied
  return {
    rollback: async () => {
      if (session.runningTier === applied && current()) {
        session.runningTier = pending
        background = true
        await withTimeoutResult(restore(), TIER_ADMISSION_MS)
      }
    }
  }
}
