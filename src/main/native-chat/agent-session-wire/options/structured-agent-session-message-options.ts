import { effectiveHandoverExecutionOptions } from '../delivery/structured-agent-session-handover-dispatch'
import { isPickedSteer } from '../providers/structured-agent-session-dispatch-input'
import {
  CODEX_MESSAGE_CONTROL_KEYS,
  codexMessageInputOptions,
  codexRunningTurnOptions,
  structuredMessageSteeringOptionsDiffer,
  type StructuredMessageSteeringInputs
} from '#shared/agent-session/options/codex-message-compiler'
import type { AgentJournalSubmission } from '#shared/agent-session/journal/agent-session-journal-types'
import type { AgentSessionJournal } from '../../agent-session-journal/store/journal-store'
import type { AgentSessionRecord } from '#shared/agent-session/lifecycle/agent-session-record'
import type { StructuredAgentSessionAdapter } from '../providers/structured-agent-session-adapter'
import type {
  StructuredAgentSessionHostDeps,
  StructuredAgentSessionProviderChild
} from '../host/structured-agent-session-host-types'
import { structuredAgentSessionImmediatePermission } from './structured-agent-session-launch-permission'
import type { AgentSessionExecutionOptions } from '#shared/agent-session/options/protocol/agent-session-execution-options'

/** A different Codex control needs a new turn: steer has no choice parameters. */
export async function waitsForCodexTurnOptions(
  record: Pick<
    AgentSessionRecord,
    'provider' | 'sessionId' | 'providerSwitchedAtFence' | 'options'
  > | null,
  journal: AgentSessionJournal,
  next: AgentJournalSubmission,
  child: StructuredAgentSessionProviderChild,
  adapter?: Pick<StructuredAgentSessionAdapter, 'captureMessageSteeringInputs'>
): Promise<boolean> {
  if (record?.provider !== 'codex') {
    return false
  }
  const message = await journal.reads.messageOptions(next.clientMessageId)
  if (!message.ordinaryMessage || !message.runningTurn) {
    return false
  }
  const options = effectiveHandoverExecutionOptions(record, next)
  return (
    codexTurnOptionsDiffer(record, options, child, adapter) &&
    !(
      isPickedSteer(journal, next.clientMessageId) &&
      codexRunningTurnOptions(codexSteeringInputs(record, child, adapter), options)
    )
  )
}

function codexSteeringInputs(
  record: Pick<AgentSessionRecord, 'sessionId'>,
  child: Pick<StructuredAgentSessionProviderChild, 'fence' | 'generation'>,
  adapter: Pick<StructuredAgentSessionAdapter, 'captureMessageSteeringInputs'> | undefined
): StructuredMessageSteeringInputs {
  return (
    adapter?.captureMessageSteeringInputs?.({
      sessionId: record.sessionId,
      fence: child.fence,
      acquisitionGeneration: child.generation
    }) ?? { kind: 'codex-unavailable' }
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
  return structuredMessageSteeringOptionsDiffer(
    codexSteeringInputs(record, child, adapter),
    options
  )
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

/** The running turn's settings, and whether the chat has since picked another approval mode. */
export function captureCodexSteeringInputs(
  deps: Pick<StructuredAgentSessionHostDeps, 'adapter' | 'agents' | 'isReadOnlySession'>,
  record: Pick<AgentSessionRecord, 'provider' | 'sessionId' | 'permissionMode'>,
  child: Pick<StructuredAgentSessionProviderChild, 'fence' | 'generation'>
): StructuredMessageSteeringInputs {
  const input = codexSteeringInputs(record, child, deps.adapter)
  const running = deps.adapter.runningPermissionMode?.(record.sessionId)
  const desired = structuredAgentSessionImmediatePermission(deps, record) ?? 'own'
  const effective = deps.adapter.effectivePermissionMode?.(record.sessionId, desired) ?? desired
  return input.kind === 'codex' && running !== undefined && running !== effective
    ? { ...input, approvalModeDiffers: true }
    : input
}

/** A steer choosing other settings than the running turn's is queued; one whose sender chose none
 *  still joins, unless Plan mode or the approval mode differs. */
export async function codexSteerDelivery(
  record: Parameters<typeof captureCodexSteeringInputs>[1],
  options: AgentSessionExecutionOptions | undefined,
  child: StructuredAgentSessionProviderChild | null | undefined,
  readWork: Parameters<typeof codexSteerNeedsNewTurn>[3],
  deps: Parameters<typeof captureCodexSteeringInputs>[0],
  withRunningTurnOptions: boolean | undefined
): Promise<'queue' | 'steer'> {
  if (!child || !(await codexSteerNeedsNewTurn(record, options, child, readWork, deps.adapter))) {
    return 'steer'
  }
  return withRunningTurnOptions &&
    codexRunningTurnOptions(captureCodexSteeringInputs(deps, record, child), options)
    ? 'steer'
    : 'queue'
}

/** Whether a card's Codex choices differ from any send still opening a turn, which it would join
 *  as a steer. Identical choices resolve alike, so only those may hand over before it opens. */
export function codexChoicesDifferFromOpeningSends(
  record: Pick<AgentSessionRecord, 'providerSwitchedAtFence'> | null,
  options: AgentSessionExecutionOptions | undefined,
  opening: readonly AgentJournalSubmission[]
): boolean {
  const choices = codexMessageInputOptions(options ?? {})
  // The saved options can change after an opener left, so they do not say what it runs on.
  const switched = { providerSwitchedAtFence: record?.providerSwitchedAtFence }
  return opening.some((submission) => {
    const opener = codexMessageInputOptions(
      effectiveHandoverExecutionOptions(switched, submission) ?? {}
    )
    return CODEX_MESSAGE_CONTROL_KEYS.some((key) => choices[key] !== opener[key])
  })
}
