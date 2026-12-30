// Compaction, turn interruption, and options snapshot helpers for MuseMspSession.

import { errorMessage } from '#shared/errors/error-message'
import {
  agentSessionFailureFact,
  providerDiagnostic
} from '#shared/agent-session/failures/agent-session-failure'
import { agentSessionFailureWords } from '#shared/agent-session/failures/agent-session-failure-words'
import type {
  AgentSessionCommandAdmission,
  StructuredAgentSessionCommandRun
} from '../../native-chat/agent-session-wire/providers/structured-agent-session-adapter'
import type { JsonlRpcTimelineLane } from '../../jsonl-rpc/timeline-lane'
import { spellProviderTimelineKey } from '../../native-chat/agent-session-timeline/provider-timeline-identity'
import type { providerTimelineSink } from '../../native-chat/agent-session-timeline/provider-timeline-plan'
import type { StructuredAgentSessionLogger } from '../../native-chat/agent-session-wire/host/structured-agent-session-logger'
import type { MspConnection } from './msp-connection'
import { buildMuseReportedOptions, mapMuseModelCatalogEntry } from './msp-options'
import { MspRpcError } from './msp-protocol-errors'
import { MuseMspPrompts } from './msp-prompts'
import type { MspModelCatalogEntry } from './msp-protocol'
import { createMuseMspTimelineLane, fillMuseViewGap } from './msp-session-lifecycle'
import { MuseMspSubagents } from './msp-subagents'
import { MuseMspTimeline } from './msp-timeline'
import type { MuseMspSessionDeps } from './msp-session'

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
  let written = false
  try {
    await connection.command(
      'session/compact',
      {
        sessionId: mspSessionId,
        ...(command.instructions?.trim() && connection.experimentalApi
          ? { instructions: command.instructions.trim() }
          : {})
      },
      {
        timeoutMs: 60_000,
        onWrite: () => {
          written = true
        }
      }
    )
    // A turn Muse opened before this reply already superseded the command turn.
    if (lane.openTurnId === null || lane.openTurnId === command.turnId) {
      lane.apply([
        {
          // Omit turn so decideTurnEnd closes the host's open command turn rather than a provider key.
          type: 'turn.end',
          at: Date.now(),
          state: 'completed',
          outcome: 'success'
        }
      ])
    }
    onActiveChange(null)
    return { state: 'accepted', providerIdentity: null }
  } catch (error) {
    onActiveChange(null)
    lane.forgetCommand(command.turnId)
    // Unknown only when the connection closed with no answer: its exit then settles the send.
    if (written && connection.closed && !(error instanceof MspRpcError)) {
      throw error
    }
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

export function resolveMuseInterruptTurnId(input: {
  mspSessionId: string
  activeMspTurnId: string | null
  turnId: string | undefined
}): string | null {
  if (input.turnId === undefined) {
    return input.activeMspTurnId
  }
  const activeJournalId = input.activeMspTurnId
    ? spellProviderTimelineKey(input.mspSessionId, {
        source: 'provider',
        value: input.activeMspTurnId
      })
    : null
  if (input.turnId === activeJournalId) {
    return input.activeMspTurnId
  }
  return input.turnId.startsWith('p:') ? null : input.turnId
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

export const buildMuseSessionOptionsSnapshot = (input: {
  model: string | undefined
  effort: string | undefined
  entries: readonly MspModelCatalogEntry[]
}) => ({
  current: buildMuseReportedOptions({ model: input.model, effort: input.effort }),
  models: input.entries.map(mapMuseModelCatalogEntry)
})

export function createMuseSessionTranslators(ctx: {
  orcaSessionId: string
  mspSessionId: string
  generation: string
  sink: NonNullable<ReturnType<typeof providerTimelineSink>>
  connection: MspConnection
  heldSends: Set<string>
  pendingTurnItems: Map<string, string>
  onSettled: MuseMspSessionDeps['onSettled']
  onChildWorkEvidence: MuseMspSessionDeps['onChildWorkEvidence']
  onNameChanged: MuseMspSessionDeps['onNameChanged']
  events: Parameters<NonNullable<MuseMspSessionDeps['onChildWorkEvidence']>>[2]
  logger: StructuredAgentSessionLogger
  currentModel: string | undefined
  contextLimits?: ReadonlyMap<string, number>
  closeUnexpected: () => void
  onTurnEnded: () => void
  onModelChanged: (modelId: string) => void
  onEffortChanged: (effort: string) => void
  onApprovalModeChanged: (mode: string | undefined) => void
  onSkillsChanged: () => void
  onViewCursor: (cursor: string) => void
}) {
  const lane = createMuseMspTimelineLane({
    sessionId: ctx.orcaSessionId,
    namespace: ctx.mspSessionId,
    generation: ctx.generation,
    sink: ctx.sink,
    pauseReading: () => ctx.connection.pauseReading(),
    resumeReading: () => ctx.connection.resumeReading(),
    heldSends: ctx.heldSends,
    pendingTurnItems: ctx.pendingTurnItems,
    onSettled: ctx.onSettled,
    onLaneFailed: (reason) => {
      ctx.closeUnexpected()
      ctx.logger.warn('Muse MSP timeline lane failed', {
        scope: 'muse-msp',
        sessionId: ctx.orcaSessionId,
        reason
      })
    }
  })
  const prompts = new MuseMspPrompts(ctx.connection, lane, ctx.mspSessionId)
  const subagents = new MuseMspSubagents(ctx.connection, ctx.mspSessionId, (evidence) =>
    ctx.onChildWorkEvidence?.(ctx.orcaSessionId, evidence, ctx.events)
  )
  const timeline = new MuseMspTimeline(ctx.connection, ctx.mspSessionId, prompts, subagents, {
    onTurnEnded: ctx.onTurnEnded,
    onModelChanged: ctx.onModelChanged,
    onEffortChanged: ctx.onEffortChanged,
    onApprovalModeChanged: ctx.onApprovalModeChanged,
    onNameChanged: (name) => ctx.onNameChanged?.(ctx.orcaSessionId, name),
    onSkillsChanged: ctx.onSkillsChanged,
    onViewCursor: ctx.onViewCursor,
    onViewGap: (after, next, onNotification) =>
      void fillMuseViewGap({
        connection: ctx.connection,
        mspSessionId: ctx.mspSessionId,
        after,
        next,
        onNotification
      }),
    onAsyncEvents: (events) => lane.apply(events)
  })
  if (ctx.contextLimits) {
    timeline.setContextLimits(ctx.contextLimits)
  }
  timeline.setActiveModel(ctx.currentModel)
  return { lane, prompts, subagents, timeline }
}
