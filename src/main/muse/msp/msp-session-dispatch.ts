// Turn dispatch (turn/start + mid-turn turn/steer) for MuseMspSession.

import type { AgentChatPermissionChoice } from '#shared/agent-launch/permissions/agent-chat-permission-mode'
import { errorMessage } from '#shared/errors/error-message'
import { isAbortSignalReason, throwIfSignalAborted } from '#shared/concurrency/abort-signal-reason'
import {
  agentSessionFailureFact,
  providerDiagnostic
} from '#shared/agent-session/failures/agent-session-failure'
import { agentSessionFailureWords } from '#shared/agent-session/failures/agent-session-failure-words'
import type { AgentJournalMessageItem } from '#shared/agent-session/journal/agent-session-journal-types'
import { messageWords } from '#shared/agent-session/lifecycle/stopping/agent-session-stopped-history'
import { dispatchedBody } from '../../native-chat/agent-session-wire/delivery/structured-agent-session-handover-dispatch'
import type { AgentSessionDispatchOutcome } from '../../native-chat/agent-session-wire/providers/structured-agent-session-adapter'
import {
  StructuredAgentSessionInputNotAdmitted,
  type StructuredAgentSessionInputAdmission
} from '../../native-chat/agent-session-wire/delivery/structured-agent-session-input-admission'
import {
  assertLiveInputTurn,
  liveInputNotDelivered,
  refuseLiveInput,
  type StructuredAgentSessionDispatchInput
} from '../../native-chat/agent-session-wire/providers/structured-agent-session-dispatch-input'
import { spellProviderTimelineKey } from '../../native-chat/agent-session-timeline/provider-timeline-identity'
import type { JsonlRpcTimelineLane } from '../../jsonl-rpc/timeline-lane'
import type { MspConnection } from './msp-connection'
import { applyMuseDispatchOptions } from './msp-options'
import {
  MSP_ERROR_CODES,
  MspRpcError,
  isMspAuthError,
  mspTurnStartResultSchema,
  mspTurnSteerResultSchema,
  type MspTurnInputPart
} from './msp-protocol'
import type { MuseMspSessionSkillCatalog } from './msp-model-catalog'
import type { MuseMspSessionApprovalMode } from './msp-session-approval-mode'
import type { MuseMspTimeline } from './msp-timeline'
import { attachmentRejectionOutcome, buildMspTurnInputParts, museSkill } from './msp-turn-input'

export { buildMspTurnInputParts } from './msp-turn-input'
export {
  buildMuseSessionOptionsSnapshot,
  compactMuseMspSession,
  interruptMuseMspTurn
} from './msp-session-controls'

const TURN_TIMEOUT_MS = 30_000

const journalTurnKey = (mspSessionId: string, turnId: string) =>
  spellProviderTimelineKey(mspSessionId, { source: 'provider', value: turnId })

const activeJournalTurn = (
  mspSessionId: string,
  timeline: MuseMspTimeline,
  lane: JsonlRpcTimelineLane
) => {
  const mspTurnId = timeline.activeTurnId
  const expected = mspTurnId ? journalTurnKey(mspSessionId, mspTurnId) : null
  return expected && lane.openTurnId === expected ? expected : null
}

async function awaitApprovalSettledOrReplace(
  approval: MuseMspSessionApprovalMode,
  signal: AbortSignal | undefined,
  liveSteer: boolean
): Promise<void> {
  try {
    await approval.settled(signal)
  } catch (error) {
    if (isAbortSignalReason(signal, error)) {
      throw error
    }
    if (liveSteer) {
      refuseLiveInput()
    }
    // Muse may still run a wider mode, so a fresh process takes this message.
    throw new StructuredAgentSessionInputNotAdmitted(undefined, 'replaced')
  }
}

async function prepareApprovalOutsideLock(ctx: {
  input: StructuredAgentSessionDispatchInput
  mspSessionId: string
  connection: MspConnection
  approval: MuseMspSessionApprovalMode
  prepareMode: AgentChatPermissionChoice
  prepareSeq: number | null
  liveTurnId?: string
  activeTurnId?: () => string | null
}): Promise<'stale' | 'ready'> {
  const { input, mspSessionId, connection, approval, prepareMode, prepareSeq } = ctx
  const liveSteer = ctx.liveTurnId !== undefined
  throwIfSignalAborted(input.signal)
  if (connection.closed || (input.isCurrent && !input.isCurrent())) {
    if (liveSteer) {
      refuseLiveInput()
    }
    return 'stale'
  }
  if (liveSteer) {
    assertLiveInputTurn(ctx.liveTurnId, ctx.activeTurnId?.())
  }
  // Re-verify live choice and approval sequence after leaving serialize so a stale pick never writes.
  const liveSaved = approval.readSavedChoice()
  if ((liveSaved && liveSaved !== prepareMode) || approval.sequence !== prepareSeq) {
    return 'ready'
  }
  const readiness = approval.checkReadyForTurn(prepareMode)
  if (readiness === 'acquire') {
    if (liveSteer) {
      refuseLiveInput()
    }
    throw new StructuredAgentSessionInputNotAdmitted(undefined, 'permission')
  }
  if (readiness === 'apply') {
    void approval.apply(mspSessionId, prepareMode).catch(() => undefined)
  }
  await awaitApprovalSettledOrReplace(approval, input.signal, liveSteer)
  return 'ready'
}

async function admitAndStartMuseTurn(ctx: {
  input: StructuredAgentSessionDispatchInput
  mspSessionId: string
  connection: MspConnection
  approval: MuseMspSessionApprovalMode
  skills?: MuseMspSessionSkillCatalog
  parts: MspTurnInputPart[]
  onTurnStartSent: () => void
}): Promise<{ commandId: string; result: unknown } | AgentSessionDispatchOutcome> {
  const { input, mspSessionId, connection, approval, skills } = ctx
  let currentBody = input.body
  let currentParts = ctx.parts
  let candidate = museSkill(currentBody, input.prependedContext)
  const isStale = () =>
    connection.closed || Boolean(skills?.closed) || Boolean(input.isCurrent && !input.isCurrent())
  for (let attempt = 0; attempt < 8; attempt += 1) {
    throwIfSignalAborted(input.signal)
    const first = !isStale() && candidate ? skills?.waitFirst(input.signal) : undefined
    if (first) {
      await first
      throwIfSignalAborted(input.signal)
    }
    if (isStale()) {
      return liveInputNotDelivered()
    }
    let prepareMode: AgentChatPermissionChoice | null = null
    let prepareSeq: number | null = null
    let prepareBody: AgentJournalMessageItem | undefined
    let pendingCommand: Promise<{ commandId: string; result: unknown }> | undefined
    let sentInput: MspTurnInputPart[] | undefined

    const trySend = (
      desiredMode: AgentChatPermissionChoice,
      preparedBody?: AgentJournalMessageItem
    ): StructuredAgentSessionInputAdmission => {
      if (isStale()) {
        throw new StructuredAgentSessionInputNotAdmitted(liveInputNotDelivered())
      }
      if (
        preparedBody &&
        preparedBody !== currentBody &&
        JSON.stringify(preparedBody.blocks) !== JSON.stringify(currentBody.blocks)
      ) {
        prepareBody = preparedBody
        return { kind: 'prepare' }
      }
      const readiness = approval.checkReadyForTurn(desiredMode)
      if (readiness === 'acquire') {
        return { kind: 'acquire', reason: 'permission' }
      }
      if (readiness === 'settle' || readiness === 'apply') {
        prepareMode = desiredMode
        prepareSeq = approval.sequence
        return { kind: 'prepare' }
      }
      const hit = candidate && skills?.has(candidate.part.selector) ? candidate : null
      sentInput = hit ? [hit.part, ...currentParts.filter((p) => p.type === 'image')] : currentParts
      pendingCommand = connection.command(
        'turn/start',
        {
          sessionId: mspSessionId,
          input: sentInput,
          ifBusy: 'queue',
          ...(hit ? { displayText: hit.displayText } : {}),
          ...(input.executionOptions?.effort
            ? { reasoningEffort: input.executionOptions.effort }
            : {})
        },
        { timeoutMs: TURN_TIMEOUT_MS, signal: input.signal, onWrite: ctx.onTurnStartSent }
      )
      return { kind: 'sent', response: pendingCommand }
    }

    const admission = input.admitFreshInput
      ? await input.admitFreshInput(
          (mode, _inheritRunning, body) => trySend(mode, body),
          input.signal,
          'fresh'
        )
      : trySend(approval.desiredChoice)

    if (admission.kind === 'sent' && pendingCommand) {
      return await pendingCommand.catch((error: unknown) => {
        if (
          sentInput?.[0]?.type === 'skill' &&
          error instanceof MspRpcError &&
          error.code === MSP_ERROR_CODES.skillNotFound
        ) {
          skills?.evict(sentInput[0].selector)
        }
        throw error
      })
    }
    if (admission.kind === 'acquire') {
      throw new StructuredAgentSessionInputNotAdmitted(undefined, admission.reason ?? 'permission')
    }
    if (prepareBody) {
      const p = input.prependedContext
      const ownBlocks = !p
        ? null
        : 'blocks' in p
          ? input.body.blocks.slice(p.blocks)
          : [{ type: 'text' as const, text: messageWords(input.body).slice(p.textChars) }]
      const own = ownBlocks ? { ...input.body, blocks: ownBlocks } : input.body
      candidate = museSkill(prepareBody, dispatchedBody(own, prepareBody).prependedContext)
      currentBody = prepareBody
      try {
        currentParts = await buildMspTurnInputParts(currentBody, input.signal)
      } catch (error) {
        if (isAbortSignalReason(input.signal, error)) {
          throw error
        }
        return attachmentRejectionOutcome(error)
      }
      continue
    }
    if (
      prepareMode &&
      (await prepareApprovalOutsideLock({ ...ctx, prepareMode, prepareSeq })) === 'stale'
    ) {
      return liveInputNotDelivered()
    }
  }
  throw new StructuredAgentSessionInputNotAdmitted(undefined, 'replaced')
}

async function trySteerMuseTurn(
  ctx: Parameters<typeof dispatchMuseMspTurn>[0] & {
    parts: MspTurnInputPart[]
    onRequestWritten: (written: boolean) => void
  }
): Promise<AgentSessionDispatchOutcome | null> {
  const { input, orcaSessionId, mspSessionId, connection, lane, timeline, approval } = ctx
  const liveSteer = input.liveTurnId !== undefined
  const activeJournalTurnId = () => activeJournalTurn(mspSessionId, timeline, lane)

  for (let attempt = 0; attempt < 8; attempt += 1) {
    throwIfSignalAborted(input.signal)
    if (connection.closed || (input.isCurrent && !input.isCurrent())) {
      ctx.heldSends.delete(input.clientMessageId)
      if (liveSteer) {
        refuseLiveInput()
      }
      return liveInputNotDelivered()
    }
    let prepareMode: AgentChatPermissionChoice | null = null
    let prepareSeq: number | null = null
    let noActiveTurn = false
    let pendingCommand: Promise<{ commandId: string; result: unknown }> | undefined
    let targetMspTurnId: string | null = null
    let targetTurnIdentity: typeof lane.openTurnIdentity = null

    const trySend = (
      desiredMode: AgentChatPermissionChoice
    ): StructuredAgentSessionInputAdmission => {
      if (connection.closed || (input.isCurrent && !input.isCurrent())) {
        refuseLiveInput()
      }
      const mspTurnId = timeline.activeTurnId
      if (liveSteer) {
        assertLiveInputTurn(input.liveTurnId, activeJournalTurnId())
      } else if (!mspTurnId) {
        noActiveTurn = true
        return { kind: 'prepare' }
      }
      const readiness = approval.checkReadyForTurn(desiredMode)
      if (readiness === 'acquire') {
        return { kind: 'acquire', reason: 'permission' }
      }
      if (readiness === 'settle' || readiness === 'apply') {
        prepareMode = desiredMode
        prepareSeq = approval.sequence
        return { kind: 'prepare' }
      }
      targetMspTurnId = mspTurnId!
      targetTurnIdentity =
        lane.openTurnId === journalTurnKey(mspSessionId, targetMspTurnId)
          ? lane.openTurnIdentity
          : null
      pendingCommand = connection.command(
        'turn/steer',
        {
          sessionId: mspSessionId,
          expectedTurnId: targetMspTurnId,
          input: ctx.parts,
          ...(input.executionOptions?.effort
            ? { reasoningEffort: input.executionOptions.effort }
            : {})
        },
        {
          timeoutMs: TURN_TIMEOUT_MS,
          signal: input.signal,
          onWrite: () => ctx.onRequestWritten(true)
        }
      )
      return { kind: 'sent', response: pendingCommand }
    }

    const admission = input.admitFreshInput
      ? await input.admitFreshInput((mode) => trySend(mode), input.signal, 'steer')
      : trySend(approval.desiredChoice)

    if (admission.kind === 'sent' && pendingCommand) {
      try {
        const { commandId, result } = await pendingCommand
        const steered = mspTurnSteerResultSchema.parse(result)
        timeline.registerCommand(commandId, input.clientMessageId)
        ctx.pendingTurnItems.set(input.clientMessageId, `steer:${commandId}`)
        ctx.heldSends.delete(input.clientMessageId)
        const matchedTurn =
          targetTurnIdentity && steered.turnId === targetMspTurnId ? targetTurnIdentity : undefined
        return {
          state: 'accepted',
          providerIdentity: {
            provider: 'legacy',
            agent: 'muse',
            sessionId: orcaSessionId,
            recordId: `steer:${commandId}`
          },
          answeredInTurn: {
            turn: matchedTurn ?? {
              provider: 'legacy',
              agent: 'muse',
              sessionId: orcaSessionId,
              recordId: `turn:${steered.turnId}`
            },
            via: 'steer'
          },
          ranOptions: ctx.getCurrentOptions()
        }
      } catch (error) {
        if (!(error instanceof MspRpcError) || error.code !== MSP_ERROR_CODES.commandRejected) {
          throw error
        }
        // Muse explicitly rejected the steer, proving no turn/steer took effect.
        ctx.onRequestWritten(false)
        if (liveSteer) {
          refuseLiveInput()
        }
        return null
      }
    }
    if (admission.kind === 'acquire') {
      if (liveSteer) {
        refuseLiveInput()
      }
      throw new StructuredAgentSessionInputNotAdmitted(undefined, admission.reason ?? 'permission')
    }
    if (noActiveTurn) {
      return null
    }
    if (prepareMode) {
      const prepared = await prepareApprovalOutsideLock({
        ...ctx,
        prepareMode,
        prepareSeq,
        ...(liveSteer ? { liveTurnId: input.liveTurnId, activeTurnId: activeJournalTurnId } : {})
      })
      if (prepared === 'stale') {
        ctx.heldSends.delete(input.clientMessageId)
        return liveInputNotDelivered()
      }
    }
  }
  if (liveSteer) {
    refuseLiveInput()
  }
  throw new StructuredAgentSessionInputNotAdmitted(undefined, 'replaced')
}

export async function dispatchMuseMspTurn(ctx: {
  input: StructuredAgentSessionDispatchInput
  orcaSessionId: string
  mspSessionId: string
  connection: MspConnection
  lane: JsonlRpcTimelineLane
  timeline: MuseMspTimeline
  heldSends: Set<string>
  pendingTurnItems: Map<string, string>
  getCurrentOptions: () => Readonly<Record<string, string>>
  approval: MuseMspSessionApprovalMode
  skills?: MuseMspSessionSkillCatalog
  applyOption: (key: string, value: string, signal?: AbortSignal) => Promise<unknown>
}): Promise<AgentSessionDispatchOutcome> {
  const { input, orcaSessionId, mspSessionId, connection, lane, timeline } = ctx
  const liveSteer = input.liveTurnId !== undefined
  const assertProcessMatches = (): void => {
    if (liveSteer) {
      assertLiveInputTurn(input.liveTurnId, activeJournalTurn(mspSessionId, timeline, lane))
    }
    if (ctx.approval.requiresAcquisition(ctx.approval.desiredChoice)) {
      if (liveSteer) {
        refuseLiveInput()
      }
      throw new StructuredAgentSessionInputNotAdmitted(undefined, 'permission')
    }
  }

  let parts: MspTurnInputPart[]
  try {
    parts = await buildMspTurnInputParts(input.body, input.signal)
  } catch (error) {
    if (isAbortSignalReason(input.signal, error)) {
      throw error
    }
    return attachmentRejectionOutcome(error)
  }
  input.signal?.throwIfAborted()
  if (connection.closed || (input.isCurrent && !input.isCurrent())) {
    return liveInputNotDelivered()
  }
  assertProcessMatches()

  input.onInputPreparation?.()
  if (!(await applyMuseDispatchOptions({ ...ctx, assertProcessMatches }))) {
    return liveSteer ? refuseLiveInput() : liveInputNotDelivered()
  }
  input.onExecutionSnapshot?.()
  if (input.beforeDispatch) {
    await input.beforeDispatch()
    assertProcessMatches()
  }
  input.signal?.throwIfAborted()
  if (connection.closed || (input.isCurrent && !input.isCurrent())) {
    return liveInputNotDelivered()
  }

  ctx.heldSends.add(input.clientMessageId)

  let requestWritten = false
  try {
    if (liveSteer || timeline.activeTurnId) {
      const steeredOutcome = await trySteerMuseTurn({
        ...ctx,
        parts,
        onRequestWritten: (written) => {
          requestWritten = written
        }
      })
      if (steeredOutcome) {
        return steeredOutcome
      }
      if (liveSteer) {
        refuseLiveInput()
      }
    }

    const startOutcome = await admitAndStartMuseTurn({
      ...ctx,
      parts,
      onTurnStartSent: () => {
        requestWritten = true
      }
    })
    if ('state' in startOutcome) {
      ctx.heldSends.delete(input.clientMessageId)
      return startOutcome
    }
    const { commandId, result } = startOutcome
    const started = mspTurnStartResultSchema.parse(result)
    timeline.registerCommand(commandId, input.clientMessageId)
    ctx.pendingTurnItems.set(input.clientMessageId, `turn:${started.turnId}`)
    if (timeline.activeTurnId === null && started.disposition === 'started') {
      timeline.noteTurnStarted(started.turnId)
      lane.apply([{ type: 'turn.open', turn: started.turnId, at: Date.now() }])
    }
    ctx.heldSends.delete(input.clientMessageId)
    return {
      state: 'accepted',
      providerIdentity: {
        provider: 'legacy',
        agent: 'muse',
        sessionId: orcaSessionId,
        recordId: `user:${commandId}`
      },
      ranOptions: ctx.getCurrentOptions()
    }
  } catch (error) {
    ctx.heldSends.delete(input.clientMessageId)
    if (
      error instanceof StructuredAgentSessionInputNotAdmitted ||
      (!requestWritten && isAbortSignalReason(input.signal, error))
    ) {
      throw error
    }
    const detail = errorMessage(error)
    if (requestWritten && !(error instanceof MspRpcError)) {
      return { state: 'unknown', reason: detail }
    }
    const fact =
      error instanceof MspRpcError && error.code === MSP_ERROR_CODES.skillNotFound
        ? agentSessionFailureFact('providerRejected', { neverReachedAgent: true })
        : agentSessionFailureFact(isMspAuthError(error) ? 'notSignedIn' : 'providerRejected', {
            detail: providerDiagnostic(detail, 'person')
          })
    return {
      state: 'rejected',
      ...agentSessionFailureWords(fact, { surface: 'rejection', agentName: 'Muse' })
    }
  }
}
