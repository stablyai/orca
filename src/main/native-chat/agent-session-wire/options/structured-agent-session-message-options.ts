import { structuredAgentSessionChildAcceptsInput } from '../delivery/structured-agent-session-input-readiness'
import type { StructuredAgentSessionObservedWork } from '../observations/structured-agent-session-observed-work'
import type { StructuredAgentSessionMutationContext } from '../operations/structured-agent-session-mutation-context'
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

/** A personal steer may change only the active turn's speed, never the thread defaults. */
export async function codexSteerNeedsNewTurn(
  record: Pick<AgentSessionRecord, 'provider' | 'sessionId'> | null | undefined,
  options: AgentSessionExecutionOptions | undefined,
  child: StructuredAgentSessionProviderChild | null | undefined,
  readWork: () => Promise<StructuredAgentSessionObservedWork | null>,
  context: StructuredAgentSessionMutationContext,
  personal: boolean,
  steerIntoTurnItemId?: string
): Promise<boolean> {
  const { adapter } = context.deps
  if (
    record?.provider !== 'codex' ||
    !child ||
    !codexTurnOptionsDiffer(record, options, child, adapter)
  ) {
    return false
  }
  const work = await readWork()
  const turnId = work?.activeTurnId()
  if (!work || !turnId) {
    return false
  }
  if (
    !personal ||
    !options ||
    !adapter.updateTurnServiceTier ||
    work.hasActionablePrompt() ||
    (steerIntoTurnItemId && work.activeTurn()?.item.itemId !== steerIntoTurnItemId)
  ) {
    return true
  }
  const binding = {
    sessionId: record.sessionId,
    fence: child.fence,
    acquisitionGeneration: child.generation
  }
  const input = adapter.captureMessageSteeringInputs?.(binding)
  if (input?.kind !== 'codex') {
    return true
  }
  const { activeInput, active } = input.compiler
  const serviceTier = codexMessageInputOptions(options, activeInput, active).serviceTier
  if (
    !activeInput.serviceTier ||
    !serviceTier ||
    serviceTier === activeInput.serviceTier ||
    structuredMessageSteeringOptionsDiffer(input, {
      ...options,
      serviceTier: activeInput.serviceTier
    }) ||
    !structuredAgentSessionChildAcceptsInput({
      child,
      work,
      stopping: await context.readStopping(record.sessionId),
      current: context.sessions.get(record.sessionId)?.child === child
    })
  ) {
    return true
  }
  return (
    !(await adapter.updateTurnServiceTier({ ...binding, turnId, serviceTier })) ||
    context.sessions.get(record.sessionId)?.child !== child ||
    codexTurnOptionsDiffer(record, options, child, adapter)
  )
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
