import { STANDARD_SERVICE_TIER } from '../../../../shared/agent-session/options/reconciliation/structured-agent-session-effective-tier'
import { effectiveHandoverExecutionOptions } from '../delivery/structured-agent-session-handover-dispatch'
import {
  CODEX_MESSAGE_CONTROL_KEYS,
  codexMessageInputOptions,
  structuredMessageSteeringOptionsDiffer
} from '../../../../shared/agent-session/options/codex-message-compiler'
import type { AgentJournalSubmission } from '../../../../shared/agent-session/journal/agent-session-journal-types'
import type { AgentSessionJournalReads } from '../../agent-session-journal/journal-reads'
import type { AgentSessionRecord } from '../../../../shared/agent-session/lifecycle/agent-session-record'
import type { StructuredAgentSessionAdapter } from '../providers/structured-agent-session-adapter'
import type { StructuredAgentSessionProviderChild } from '../host/structured-agent-session-host-types'
import type { AgentSessionExecutionOptions } from '../../../../shared/agent-session/options/protocol/agent-session-execution-options'

export function retryMessageOptions(
  record: AgentSessionRecord | null,
  base: Readonly<Record<string, string>> | undefined
): Record<string, string> | undefined {
  const session = record?.options
  const { model, effort: _effort, ...rest } = base ?? {}
  const next: Record<string, string> = {
    ...rest,
    ...(session?.model ? { model: session.model } : {}),
    ...(session?.effort ? { effort: session.effort } : {})
  }
  // Retrying on a different model must not carry the old model's paid speed.
  if (record?.provider === 'codex' && model !== session?.model) {
    const hadSpeed = next.serviceTier !== undefined || next.fastMode !== undefined
    delete next.serviceTier
    delete next.fastMode
    if (session?.serviceTier) {
      next.serviceTier = session.serviceTier
    } else if (session?.fastMode) {
      next.fastMode = session.fastMode
    } else if (hadSpeed) {
      next.serviceTier = STANDARD_SERVICE_TIER
    }
  }
  return Object.keys(next).length > 0 ? next : undefined
}

/** A different Codex control needs a new turn: steer has no choice parameters. */
export async function waitsForCodexTurnOptions(
  record: Pick<AgentSessionRecord, 'provider' | 'sessionId' | 'providerSwitchedAtFence'> | null,
  journal: { reads: Pick<AgentSessionJournalReads, 'messageOptions'> },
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
    adapter
  )
}

export function codexTurnOptionsDiffer(
  record: Pick<AgentSessionRecord, 'provider' | 'sessionId'>,
  options: AgentSessionExecutionOptions | undefined,
  child: StructuredAgentSessionProviderChild,
  adapter?: Pick<StructuredAgentSessionAdapter, 'captureMessageSteeringInputs'>
): boolean {
  if (record.provider !== 'codex') {
    return false
  }
  const input = adapter?.captureMessageSteeringInputs?.({
    sessionId: record.sessionId,
    fence: child.fence,
    acquisitionGeneration: child.generation
  }) ?? { kind: 'codex-unavailable' }
  return structuredMessageSteeringOptionsDiffer(input, options)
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
