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
import type { MspConnection } from './msp-connection'
import { buildMuseReportedOptions, mapMuseModelCatalogEntry } from './msp-options'
import type { MspModelCatalogEntry } from './msp-protocol'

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

export const buildMuseSessionOptionsSnapshot = (input: {
  model: string | undefined
  effort: string | undefined
  entries: readonly MspModelCatalogEntry[]
}) => ({
  current: buildMuseReportedOptions({ model: input.model, effort: input.effort }),
  models: input.entries.map(mapMuseModelCatalogEntry)
})
