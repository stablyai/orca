import type { HostAccountOptions } from '../operations/structured-agent-session-send-preparation'
import type { AgentJournalMessageItem } from '../../../../shared/agent-session/journal/agent-session-journal-types'
import type {
  AgentSessionMutationEnvelope,
  AgentSessionMutationResult,
  AgentSessionSendResult
} from '../../../../shared/agent-session/agent-session-wire'
import type { AgentSessionWireRefusal } from '../../../../shared/agent-session/failures/agent-session-wire-refusals'
import type { AgentChildWorkView } from '../../../../shared/agent-status/child-work/agent-status-child-work-view'
import {
  STRUCTURED_AGENT_SESSION_START_WAIT_MS,
  type SendSettlementWaitOptions
} from '../delivery/structured-agent-session-send-settlement'
import type { RestartAccountCheck } from '../providers/structured-agent-session-adapter'
import { STRUCTURED_AGENT_SESSION_STARTUP_CEILING_MS } from '../startup/structured-agent-session-startup-attempt-contract'

export type StructuredAgentSessionRestartResumeSurfaces = {
  revealSession: (
    sessionId: string
  ) => Promise<{ readable: boolean; openRefusal?: AgentSessionWireRefusal }>
  send: (
    input: HostAccountOptions & {
      envelope: AgentSessionMutationEnvelope
      body: AgentJournalMessageItem
      personsMessage?: true
      beforeRun?: () => void | Promise<void>
    }
  ) => Promise<AgentSessionMutationResult<AgentSessionSendResult>>
  awaitSendSettlement: (
    sessionId: string,
    clientMessageId: string,
    signal?: AbortSignal,
    budgetMs?: number
  ) => Promise<{ value: AgentSessionSendResult } | undefined>
  awaitSendHandedOver: (
    sessionId: string,
    clientMessageId: string
  ) => Promise<{ value: AgentSessionSendResult } | undefined>
  awaitSendDispatched: (
    sessionId: string,
    clientMessageId: string,
    signal?: AbortSignal,
    budgetMs?: number
  ) => Promise<{ value: AgentSessionSendResult } | undefined>
  readChildWork: (sessionId: string) => readonly AgentChildWorkView[] | undefined
  childWorkOpen: (sessionId: string) => boolean
  publishStatus?: (sessionId: string) => void
  /** Override the post-handover answer deadline (defaults to RESTART_ANSWER_WAIT_MS). */
  answerWaitMs?: number
  now: () => number
}

export const STRUCTURED_AGENT_SESSION_RESTART_CONTINUATION_CALLER =
  'trusted-local:restart-continuation'

type RestartResumeHostBindings = {
  reads: Pick<StructuredAgentSessionRestartResumeSurfaces, 'revealSession'>
  send: (
    caller: { callerKey: string },
    params: Parameters<StructuredAgentSessionRestartResumeSurfaces['send']>[0]
  ) => Promise<AgentSessionMutationResult<AgentSessionSendResult>>
  waitForSendSettlement: (
    sessionId: string,
    clientMessageId: string,
    options: SendSettlementWaitOptions
  ) => Promise<{ value: AgentSessionSendResult } | undefined>
}

export function structuredAgentSessionRestartResumeSurfaces(
  host: RestartResumeHostBindings,
  now: () => number,
  signal?: AbortSignal
): Omit<StructuredAgentSessionRestartResumeSurfaces, 'readChildWork' | 'childWorkOpen'> {
  return {
    revealSession: host.reads.revealSession,
    send: (params) =>
      host.send({ callerKey: STRUCTURED_AGENT_SESSION_RESTART_CONTINUATION_CALLER }, params),
    // Bound every post-handover verdict wait independently so slow sibling handovers never extend it.
    awaitSendSettlement: (sessionId, clientMessageId, signal, budgetMs) =>
      host.waitForSendSettlement(sessionId, clientMessageId, {
        budgetMs: budgetMs ?? STRUCTURED_AGENT_SESSION_START_WAIT_MS,
        ...(signal ? { signal } : {})
      }),
    // Match the startup ceiling so a wedged start cannot permanently hold a batch slot.
    awaitSendHandedOver: (sessionId, clientMessageId) =>
      host.waitForSendSettlement(sessionId, clientMessageId, {
        until: 'handed-over',
        ...(signal ? { signal } : {}),
        budgetMs: STRUCTURED_AGENT_SESSION_STARTUP_CEILING_MS
      }),
    // Bounded: a provider that never takes the send must not hold the restart action open.
    awaitSendDispatched: (sessionId, clientMessageId, signal, budgetMs) =>
      host.waitForSendSettlement(sessionId, clientMessageId, {
        until: 'dispatched',
        budgetMs: budgetMs ?? STRUCTURED_AGENT_SESSION_START_WAIT_MS,
        ...(signal ? { signal } : {})
      }),
    now
  }
}

export function structuredAgentSessionHostRestartResumeSurfaces(
  host: RestartResumeHostBindings,
  clientDelivery: Pick<
    StructuredAgentSessionRestartResumeSurfaces,
    'readChildWork' | 'childWorkOpen'
  > & { publishStatusAndSettlement: (sessionId: string) => void },
  now: () => number,
  signal?: AbortSignal
): StructuredAgentSessionRestartResumeSurfaces {
  return {
    ...structuredAgentSessionRestartResumeSurfaces(host, now, signal),
    readChildWork: clientDelivery.readChildWork,
    childWorkOpen: clientDelivery.childWorkOpen,
    publishStatus: clientDelivery.publishStatusAndSettlement
  }
}

export type ContinuationOptions = {
  move?: HostAccountOptions
  deferRefusedNote?: () => boolean
  restartAccount?: RestartAccountCheck
  answerWaitMs?: number
  boundSettlement?: <T>(task: () => Promise<T>) => Promise<T>
}
