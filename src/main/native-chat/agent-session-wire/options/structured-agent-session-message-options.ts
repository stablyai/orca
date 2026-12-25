import { effectiveHandoverExecutionOptions } from '../delivery/structured-agent-session-handover-dispatch'
import { isPickedSteer } from '../providers/structured-agent-session-dispatch-input'
import {
  CODEX_MESSAGE_CONTROL_KEYS,
  CODEX_PICKED_STEER_CONTROL_KEYS,
  codexMessageInputOptions,
  structuredMessageSteeringOptionsDiffer,
  type CodexMessageControlKey
} from '../../../../shared/agent-session/options/codex-message-compiler'
import type { AgentJournalSubmission } from '../../../../shared/agent-session/journal/agent-session-journal-types'
import type { AgentSessionJournal } from '../../agent-session-journal/store/journal-store'
import type { AgentSessionRecord } from '../../../../shared/agent-session/lifecycle/agent-session-record'
import type { StructuredAgentSessionAdapter } from '../providers/structured-agent-session-adapter'
import type { StructuredAgentSessionProviderChild } from '../host/structured-agent-session-host-types'
import type { AgentSessionExecutionOptions } from '../../../../shared/agent-session/options/protocol/agent-session-execution-options'

/** A different Codex control needs a new turn: steer has no choice parameters. */
export async function waitsForCodexTurnOptions(
  record: Pick<AgentSessionRecord, 'provider' | 'sessionId' | 'providerSwitchedAtFence'> | null,
  journal: AgentSessionJournal,
  next: AgentJournalSubmission,
  child: StructuredAgentSessionProviderChild,
  adapter?: Pick<StructuredAgentSessionAdapter, 'captureMessageSteeringInputs'>
): Promise<boolean> {
  if (record?.provider !== 'codex') {
    return false
  }
  const options = await journal.reads.messageOptions(next.clientMessageId)
  if (!options.ordinaryMessage || !options.runningTurn) {
    return false
  }
  return codexTurnOptionsDiffer(
    record,
    effectiveHandoverExecutionOptions(record, next),
    child,
    adapter,
    isPickedSteer(journal, next.clientMessageId) ? CODEX_PICKED_STEER_CONTROL_KEYS : undefined
  )
}

export function codexTurnOptionsDiffer(
  record: Pick<AgentSessionRecord, 'provider' | 'sessionId'>,
  options: AgentSessionExecutionOptions | undefined,
  child: StructuredAgentSessionProviderChild,
  adapter?: Pick<StructuredAgentSessionAdapter, 'captureMessageSteeringInputs'>,
  controlKeys?: readonly CodexMessageControlKey[]
): boolean {
  if (record.provider !== 'codex') {
    return false
  }
  const input = adapter?.captureMessageSteeringInputs?.({
    sessionId: record.sessionId,
    fence: child.fence,
    acquisitionGeneration: child.generation
  }) ?? { kind: 'codex-unavailable' }
  return structuredMessageSteeringOptionsDiffer(input, options, controlKeys)
}

/** Codex's steer carries no settings, so one choosing others than the running turn's waits for a
 *  new turn. Work is read only when the settings differ. */
export async function codexSteerNeedsNewTurn(
  record: Pick<AgentSessionRecord, 'provider' | 'sessionId'> | null | undefined,
  options: AgentSessionExecutionOptions | undefined,
  child: StructuredAgentSessionProviderChild | null | undefined,
  readWork: () => Promise<{ activeTurnId(): string | null } | null>,
  adapter: Pick<StructuredAgentSessionAdapter, 'captureMessageSteeringInputs'>
): Promise<boolean> {
  if (
    record?.provider !== 'codex' ||
    !child ||
    !codexTurnOptionsDiffer(record, options, child, adapter)
  ) {
    return false
  }
  return ((await readWork())?.activeTurnId() ?? null) !== null
}

/** Whether a card's Codex choices differ from any send still opening a turn, which it would join
 *  as a steer. Identical choices resolve alike, so only those may hand over before it opens. */
export function codexChoicesDifferFromOpeningSends(
  record: Pick<AgentSessionRecord, 'providerSwitchedAtFence'> | null,
  options: AgentSessionExecutionOptions | undefined,
  opening: readonly AgentJournalSubmission[]
): boolean {
  const choices = codexMessageInputOptions(options ?? {})
  return opening.some((submission) => {
    const opener = codexMessageInputOptions(
      effectiveHandoverExecutionOptions(record, submission) ?? {}
    )
    return CODEX_MESSAGE_CONTROL_KEYS.some((key) => choices[key] !== opener[key])
  })
}
