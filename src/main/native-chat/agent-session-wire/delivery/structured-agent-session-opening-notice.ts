import { classifyDispatchRejection } from '../../../../shared/agent-session/requests/structured-agent-session-dispatch-rejection'
import { agentSessionFailureFact } from '../../../../shared/agent-session/failures/agent-session-failure'
import type { AgentJournalSubmission } from '../../../../shared/agent-session/journal/agent-session-journal-types'
import type { StructuredAgentSessionProviderChildIdentity } from '../host/structured-agent-session-host-types'
import type { StructuredAgentSessionAdapter } from '../providers/structured-agent-session-adapter'

export type StructuredAgentSessionUnsentRejection = Parameters<typeof classifyDispatchRejection>[0]
type Adapter = Pick<StructuredAgentSessionAdapter, 'releaseOpeningNotice'>
type Send = Pick<AgentJournalSubmission, 'clientMessageId' | 'queuedMessageId'>
type Child = StructuredAgentSessionProviderChildIdentity

/** Called after the send's durable settlement, with the child it is bound to then. A direct send's
 *  rejection ends it, as does a queued card returned with a failure; a queued rejection with no
 *  verdict leaves its card waiting again as the same pending send, so it releases nothing. */
export function structuredOpeningSendRelease(
  adapter: Adapter,
  sessionId: string,
  child: () => Child,
  send: Send
): (rejection: StructuredAgentSessionUnsentRejection) => void {
  return (rejection) => {
    const { fence, generation } = child()
    if (
      generation !== null &&
      (send.queuedMessageId === undefined || classifyDispatchRejection(rejection).verdict !== null)
    ) {
      adapter.releaseOpeningNotice?.(sessionId, fence, generation, send.clientMessageId)
    }
  }
}

/** The handover a delivery run is still preparing: a throw it raises fails that exact send, never
 *  a guess at the oldest queued one. */
export class StructuredAgentSessionPreparingHandover {
  private current: { child: Child; send: Send } | null = null

  constructor(
    private readonly adapter: Adapter,
    private readonly sessionId: string
  ) {}

  begin(child: Child, send: Send): void {
    this.current = { child, send }
  }

  end(): void {
    this.current = null
  }

  /** After the run's failure durably settled `settled` as a host fault. */
  failed(settled: Send | undefined): void {
    const failed = this.current
    if (failed && settled?.clientMessageId === failed.send.clientMessageId) {
      structuredOpeningSendRelease(
        this.adapter,
        this.sessionId,
        () => failed.child,
        settled
      )({ reason: null, rejection: agentSessionFailureFact('hostFault') })
    }
  }
}
