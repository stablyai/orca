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

/** How a steer lands: queued when it chose other settings than the running turn's. One whose sender
 *  chose none joins on the running turn's own, unless the Plan mode differs. */
export async function codexSteerDelivery(
  record: Pick<AgentSessionRecord, 'provider' | 'sessionId'>,
  options: AgentSessionExecutionOptions | undefined,
  child: StructuredAgentSessionProviderChild | null | undefined,
  readWork: Parameters<typeof codexSteerNeedsNewTurn>[3],
  adapter: Pick<StructuredAgentSessionAdapter, 'captureMessageSteeringInputs'>,
  withRunningTurnOptions: boolean | undefined
): Promise<{
  deliveryMode: 'queue' | 'steer'
  joinedOptions?: AgentSessionExecutionOptions
}> {
  if (!child || !(await codexSteerNeedsNewTurn(record, options, child, readWork, adapter))) {
    return { deliveryMode: 'steer' }
  }
  const input = withRunningTurnOptions
    ? adapter.captureMessageSteeringInputs?.({
        sessionId: record.sessionId,
        fence: child.fence,
        acquisitionGeneration: child.generation
      })
    : undefined
  if (input?.kind !== 'codex') {
    return { deliveryMode: 'queue' }
  }
  const { activeInput, defaults } = input.compiler
  // A Plan pick decides what the agent may do, so it is never set aside.
  return ((options ?? defaults).interactionMode ?? 'default') ===
    (activeInput.interactionMode ?? 'default')
    ? { deliveryMode: 'steer', joinedOptions: activeInput }
    : { deliveryMode: 'queue' }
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
