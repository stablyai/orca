import { effectiveHandoverExecutionOptions } from '../delivery/structured-agent-session-handover-dispatch'
import {
  CODEX_MESSAGE_CONTROL_KEYS,
  codexMessageInputOptions,
  codexRunningTurnOptions,
  structuredMessageSteeringOptionsDiffer,
  type StructuredMessageSteeringInputs
} from '../../../../shared/agent-session/options/codex-message-compiler'
import type { AgentJournalSubmission } from '../../../../shared/agent-session/journal/agent-session-journal-types'
import type { AgentSessionJournalReads } from '../../agent-session-journal/journal-reads'
import type { AgentSessionRecord } from '../../../../shared/agent-session/lifecycle/agent-session-record'
import type { StructuredAgentSessionAdapter } from '../providers/structured-agent-session-adapter'
import type {
  StructuredAgentSessionHostDeps,
  StructuredAgentSessionProviderChild
} from '../host/structured-agent-session-host-types'
import { structuredAgentSessionImmediatePermission } from './structured-agent-session-launch-permission'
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

/** The running turn's settings, and whether the chat has since picked another approval mode. */
export function captureCodexSteeringInputs(
  deps: Pick<StructuredAgentSessionHostDeps, 'adapter' | 'agents' | 'isReadOnlySession'>,
  record: Pick<AgentSessionRecord, 'provider' | 'sessionId' | 'permissionMode'>,
  child: Pick<StructuredAgentSessionProviderChild, 'fence' | 'generation'>
): StructuredMessageSteeringInputs {
  const { sessionId } = record
  const input = deps.adapter.captureMessageSteeringInputs?.({
    sessionId,
    fence: child.fence,
    acquisitionGeneration: child.generation
  }) ?? { kind: 'codex-unavailable' }
  const running = deps.adapter.runningPermissionMode?.(sessionId)
  return input.kind === 'codex' &&
    running !== undefined &&
    running !== (structuredAgentSessionImmediatePermission(deps, record) ?? 'own')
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
  return opening.some((submission) => {
    const opener = codexMessageInputOptions(
      effectiveHandoverExecutionOptions(record, submission) ?? {}
    )
    return CODEX_MESSAGE_CONTROL_KEYS.some((key) => choices[key] !== opener[key])
  })
}
