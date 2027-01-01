import type { AgentSessionDispatchOutcome } from '../providers/structured-agent-session-dispatch-outcome'
import type { AgentJournalMessageItem } from '#shared/agent-session/journal/agent-session-journal-types'
import type { AgentChatPermissionChoice } from '#shared/agent-launch/permissions/agent-chat-permission-mode'

/** Why an unwritten input needs a new child: permission mode, tools, account switch, or replacement. */
export type StructuredAgentSessionAcquireReason =
  | 'permission'
  | 'auto'
  | 'tools'
  | 'replaced'
  | 'account'

type InputDeferred =
  | { kind: 'prepare' }
  | { kind: 'acquire'; reason?: StructuredAgentSessionAcquireReason }

export type InputDecision =
  | InputDeferred
  | { kind: 'write'; canWrite?: () => boolean; send: () => Promise<unknown> }
export type StructuredAgentSessionInputAdmission =
  | InputDeferred
  | { kind: 'sent'; response: Promise<unknown> }

export function commitInputDecision(decision: InputDecision): StructuredAgentSessionInputAdmission {
  if (decision.kind !== 'write') {
    return decision
  }
  if (decision.canWrite?.() === false) {
    return { kind: 'prepare' }
  }
  return { kind: 'sent', response: decision.send() }
}

/** The synchronous writer runs under host ordering; its response is awaited outside it. */
export type StructuredAgentSessionAdmitFreshInput = (
  enqueue: (
    mode: AgentChatPermissionChoice,
    inheritRunning: boolean,
    body?: AgentJournalMessageItem
  ) => InputDecision,
  signal?: AbortSignal,
  kind?: 'fresh' | 'steer'
) => Promise<StructuredAgentSessionInputAdmission>

/** How the owner of an input readies it for one agent process. */
export type StructuredAgentSessionInputOwner = {
  prepare: (fence: number) => Promise<AgentJournalMessageItem>
  /** Marks the send handed over; throws when it was settled or withdrawn meanwhile. */
  claim: (fence: number) => Promise<void>
}

export type StructuredAgentSessionAdmitHostInput = (
  enqueue: Parameters<StructuredAgentSessionAdmitFreshInput>[0],
  signal: AbortSignal | undefined,
  owner: StructuredAgentSessionInputOwner,
  kind?: 'fresh' | 'steer'
) => ReturnType<StructuredAgentSessionAdmitFreshInput>

export type StructuredAgentSessionContinueInput = (
  signal: AbortSignal | undefined,
  rebind: (fence: number) => Promise<void>,
  reason?: StructuredAgentSessionAcquireReason
) => Promise<
  | { kind: 'ready'; isCurrent: () => boolean }
  | { kind: 'failed'; fence: number; outcome: AgentSessionDispatchOutcome }
>

/** Host-local control, never a provider failure or a replay of a possibly written request. */
export class StructuredAgentSessionInputNotAdmitted extends Error {
  constructor(
    readonly outcome?: Extract<AgentSessionDispatchOutcome, { state: 'rejected' }>,
    readonly reason: StructuredAgentSessionAcquireReason = 'auto'
  ) {
    super('input was not admitted')
  }
}

/** Commit provider ownership in the same ordered step that checks the saved choice. */
export async function admitStructuredAgentSessionInput(
  admit: StructuredAgentSessionAdmitFreshInput | undefined,
  commit: () => void
): Promise<void> {
  if (!admit) {
    commit()
    return
  }
  const result = await admit(
    () => ({
      kind: 'write',
      send: () => {
        commit()
        return Promise.resolve()
      }
    }),
    undefined,
    'steer'
  )
  if (result.kind !== 'sent') {
    throw new StructuredAgentSessionInputNotAdmitted(
      undefined,
      result.kind === 'acquire' ? result.reason : 'permission'
    )
  }
  await result.response
}
