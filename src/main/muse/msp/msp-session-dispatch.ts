// Turn dispatch (turn/start + mid-turn turn/steer fallback) and input encoding for MuseMspSession.

import {
  AGENT_SESSION_ATTACHMENT_MAX_BYTES,
  AGENT_SESSION_MESSAGE_IMAGE_MAX_COUNT,
  AGENT_SESSION_MESSAGE_IMAGE_MAX_TOTAL_BYTES
} from '#shared/agent-session/agent-session-attachments'
import { errorMessage } from '#shared/errors/error-message'
import { isAbortSignalReason } from '#shared/concurrency/abort-signal-reason'
import {
  agentSessionFailureFact,
  providerDiagnostic,
  type AgentSessionAttachmentProblem,
  type SubmissionRejectionFact
} from '#shared/agent-session/failures/agent-session-failure'
import { agentSessionFailureWords } from '#shared/agent-session/failures/agent-session-failure-words'
import type { AgentJournalMessageItem } from '#shared/agent-session/journal/agent-session-journal-types'
import {
  NodeFileNotRegularError,
  NodeFileReadTooLargeError,
  readNodeFileWithinLimit
} from '#shared/file-content/node-bounded-file-reader'
import { agentInlineImageMimeType } from '#shared/native-chat/input/composer/agent-inline-image-types'
import type {
  AgentSessionCommandAdmission,
  AgentSessionDispatchOutcome,
  StructuredAgentSessionCommandRun
} from '../../native-chat/agent-session-wire/providers/structured-agent-session-adapter'
import { StructuredAgentSessionInputNotAdmitted } from '../../native-chat/agent-session-wire/delivery/structured-agent-session-input-admission'
import type { StructuredAgentSessionDispatchInput } from '../../native-chat/agent-session-wire/providers/structured-agent-session-dispatch-input'
import type { JsonlRpcTimelineLane } from '../../jsonl-rpc/timeline-lane'
import type { MspConnection } from './msp-connection'
import { buildMuseReportedOptions, mapMuseModelCatalogEntry } from './msp-options'
import {
  MSP_ERROR_CODES,
  MspRpcError,
  isMspAuthError,
  mspTurnStartResultSchema,
  mspTurnSteerResultSchema,
  type MspModelCatalogEntry,
  type MspTurnInputPart
} from './msp-protocol'
import type { MuseMspTimeline } from './msp-timeline'

const TURN_TIMEOUT_MS = 30_000

export class MuseTurnInputError extends Error {
  constructor(
    message: string,
    readonly failure: SubmissionRejectionFact
  ) {
    super(message)
    this.name = 'MuseTurnInputError'
  }
}

function museAttachmentError(
  message: string,
  attachment: AgentSessionAttachmentProblem
): MuseTurnInputError {
  return new MuseTurnInputError(
    message,
    agentSessionFailureFact('attachmentInvalid', { attachment, neverReachedAgent: true })
  )
}

export async function buildMspTurnInputParts(
  body: AgentJournalMessageItem,
  signal?: AbortSignal
): Promise<MspTurnInputPart[]> {
  const parts: MspTurnInputPart[] = []
  let imageCount = 0
  let totalImageBytes = 0
  for (const block of body.blocks) {
    if (block.type === 'text') {
      if (block.text.length > 0) {
        parts.push({ type: 'text', text: block.text })
      }
      continue
    }
    if (block.type === 'image-ref' && block.path) {
      imageCount += 1
      if (imageCount > AGENT_SESSION_MESSAGE_IMAGE_MAX_COUNT) {
        throw museAttachmentError(
          `Muse accepts at most ${AGENT_SESSION_MESSAGE_IMAGE_MAX_COUNT} images per turn`,
          { reason: 'tooMany', limit: AGENT_SESSION_MESSAGE_IMAGE_MAX_COUNT }
        )
      }
      const mediaType = agentInlineImageMimeType(block.path)
      if (!mediaType) {
        throw museAttachmentError(`Unsupported image type for Muse: ${block.path}`, {
          reason: 'unsupportedType'
        })
      }
      let bytes: Buffer
      try {
        bytes = (
          await readNodeFileWithinLimit(block.path, AGENT_SESSION_ATTACHMENT_MAX_BYTES, {
            regularFileOnly: true,
            ...(signal ? { signal } : {})
          })
        ).buffer
      } catch (error) {
        if (error instanceof NodeFileNotRegularError) {
          throw museAttachmentError(`Image attachment is not a regular file: ${block.path}`, {
            reason: 'notAFile'
          })
        }
        if (error instanceof NodeFileReadTooLargeError) {
          throw museAttachmentError('Image attachment exceeds maximum size for Muse', {
            reason: 'tooLarge',
            limit: AGENT_SESSION_ATTACHMENT_MAX_BYTES
          })
        }
        throw error
      }
      totalImageBytes += bytes.byteLength
      if (totalImageBytes > AGENT_SESSION_MESSAGE_IMAGE_MAX_TOTAL_BYTES) {
        throw museAttachmentError('Image attachments exceed maximum total size for Muse', {
          reason: 'totalTooLarge',
          limit: AGENT_SESSION_MESSAGE_IMAGE_MAX_TOTAL_BYTES
        })
      }
      parts.push({
        type: 'image',
        mediaType,
        base64Data: bytes.toString('base64')
      })
    }
  }
  if (parts.length === 0) {
    parts.push({ type: 'text', text: '' })
  }
  return parts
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
  approvalModeSettled: (signal?: AbortSignal) => Promise<void>
  applyOption: (key: string, value: string, signal?: AbortSignal) => Promise<unknown>
}): Promise<AgentSessionDispatchOutcome> {
  const { input, orcaSessionId, mspSessionId, connection, lane, timeline } = ctx
  let parts: MspTurnInputPart[]
  try {
    parts = await buildMspTurnInputParts(input.body, input.signal)
  } catch (error) {
    if (isAbortSignalReason(input.signal, error)) {
      throw error
    }
    const fact =
      error instanceof MuseTurnInputError
        ? error.failure
        : agentSessionFailureFact('attachmentUnreadable', { neverReachedAgent: true })
    return {
      state: 'rejected',
      ...agentSessionFailureWords(fact, { agentName: 'Muse', surface: 'rejection' })
    }
  }
  input.signal?.throwIfAborted()
  if (connection.closed || (input.isCurrent && !input.isCurrent())) {
    return {
      state: 'rejected',
      ...agentSessionFailureWords(
        agentSessionFailureFact('notDelivered', { neverReachedAgent: true }),
        { surface: 'rejection' }
      )
    }
  }

  input.onInputPreparation?.()
  const current = ctx.getCurrentOptions()
  if (input.executionOptions?.model && input.executionOptions.model !== current.model) {
    await ctx.applyOption('model', input.executionOptions.model, input.signal)
  }
  if (input.executionOptions?.effort && input.executionOptions.effort !== current.effort) {
    await ctx.applyOption('effort', input.executionOptions.effort, input.signal)
  }
  input.onExecutionSnapshot?.()
  if (input.beforeDispatch) {
    await input.beforeDispatch()
  }
  input.signal?.throwIfAborted()
  if (connection.closed || (input.isCurrent && !input.isCurrent())) {
    return {
      state: 'rejected',
      ...agentSessionFailureWords(
        agentSessionFailureFact('notDelivered', { neverReachedAgent: true }),
        { surface: 'rejection' }
      )
    }
  }

  const activeTurnId = input.liveTurnId ?? timeline.activeTurnId
  ctx.heldSends.add(input.clientMessageId)

  let abortedBeforeTurn = false
  try {
    if (activeTurnId) {
      try {
        const { commandId, result } = await connection.command(
          'turn/steer',
          {
            sessionId: mspSessionId,
            expectedTurnId: activeTurnId,
            input: parts,
            ...(input.executionOptions?.effort
              ? { reasoningEffort: input.executionOptions.effort }
              : {})
          },
          { timeoutMs: TURN_TIMEOUT_MS, signal: input.signal }
        )
        const steered = mspTurnSteerResultSchema.parse(result)
        timeline.registerCommand(commandId, input.clientMessageId)
        ctx.pendingTurnItems.set(input.clientMessageId, `steer:${commandId}`)
        ctx.heldSends.delete(input.clientMessageId)
        return {
          state: 'accepted',
          providerIdentity: {
            provider: 'legacy',
            agent: 'muse',
            sessionId: orcaSessionId,
            recordId: `steer:${commandId}`
          },
          answeredInTurn: {
            turn: {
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
      }
    }

    try {
      await ctx.approvalModeSettled(input.signal)
    } catch (error) {
      if (isAbortSignalReason(input.signal, error)) {
        abortedBeforeTurn = true
        throw error
      }
      // Muse may still run a wider mode, so a fresh process takes this message.
      throw new StructuredAgentSessionInputNotAdmitted(undefined, 'replaced')
    }
    const { commandId, result } = await connection.command(
      'turn/start',
      {
        sessionId: mspSessionId,
        input: parts,
        ifBusy: 'queue',
        ...(input.executionOptions?.effort
          ? { reasoningEffort: input.executionOptions.effort }
          : {})
      },
      { timeoutMs: TURN_TIMEOUT_MS, signal: input.signal }
    )
    const started = mspTurnStartResultSchema.parse(result)
    timeline.registerCommand(commandId, input.clientMessageId)
    ctx.pendingTurnItems.set(input.clientMessageId, `turn:${started.turnId}`)
    if (timeline.activeTurnId === null && started.disposition === 'started') {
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
    if (error instanceof StructuredAgentSessionInputNotAdmitted || abortedBeforeTurn) {
      throw error
    }
    const detail = errorMessage(error)
    const fact = isMspAuthError(error)
      ? agentSessionFailureFact('notSignedIn', { detail: providerDiagnostic(detail, 'person') })
      : agentSessionFailureFact('providerRejected', {
          detail: providerDiagnostic(detail, 'person')
        })
    return {
      state: 'rejected',
      ...agentSessionFailureWords(fact, { surface: 'rejection' })
    }
  }
}

export async function compactMuseMspSession(ctx: {
  connection: MspConnection
  lane: JsonlRpcTimelineLane
  mspSessionId: string
  command: StructuredAgentSessionCommandRun
  onActiveChange: (command: StructuredAgentSessionCommandRun | null) => void
}): Promise<AgentSessionCommandAdmission> {
  const { connection, lane, mspSessionId, command, onActiveChange } = ctx
  onActiveChange(command)
  lane.beginCommand(command)
  try {
    await connection.command(
      'session/compact',
      {
        sessionId: mspSessionId,
        ...(command.instructions?.trim() && connection.experimentalApi
          ? { instructions: command.instructions.trim() }
          : {})
      },
      { timeoutMs: 60_000 }
    )
    lane.apply([
      {
        type: 'turn.end',
        turn: command.turnId,
        at: Date.now(),
        state: 'completed',
        outcome: 'success'
      }
    ])
    onActiveChange(null)
    return { state: 'accepted', providerIdentity: null }
  } catch (error) {
    onActiveChange(null)
    lane.forgetCommand(command.turnId)
    const detail = errorMessage(error)
    return {
      state: 'rejected',
      ...agentSessionFailureWords(
        agentSessionFailureFact('providerRejected', {
          detail: providerDiagnostic(detail, 'person')
        }),
        { surface: 'rejection' }
      )
    }
  }
}

export async function interruptMuseMspTurn(
  connection: MspConnection,
  mspSessionId: string,
  turnId: string
): Promise<boolean> {
  try {
    await connection.command('turn/interrupt', { sessionId: mspSessionId, turnId })
    return true
  } catch {
    try {
      await connection.command('turn/cancel', { sessionId: mspSessionId, turnId })
      return true
    } catch {
      return false
    }
  }
}

export function buildMuseSessionOptionsSnapshot(input: {
  model: string | undefined
  effort: string | undefined
  entries: readonly MspModelCatalogEntry[]
}) {
  return {
    current: buildMuseReportedOptions({ model: input.model, effort: input.effort }),
    models: input.entries.map(mapMuseModelCatalogEntry)
  }
}
