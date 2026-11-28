import type { JournalAppliedRejection } from '../../agent-session-journal/journal-writer-changes'
import type { AgentJournalSubmission } from '../../../../shared/agent-session/journal/agent-session-journal-types'
import type {
  StructuredAgentSessionProviderChild,
  StructuredAgentSessionProviderChildIdentity
} from '../host/structured-agent-session-host-types'
import type { StructuredAgentSessionAdapter } from '../providers/structured-agent-session-adapter'
import { sameProviderChild } from '../host/structured-agent-session-provider-child'

type Adapter = Pick<StructuredAgentSessionAdapter, 'releaseOpeningNotice'>
type Child = Pick<StructuredAgentSessionProviderChild, 'fence' | 'generation' | 'startedFor'>

/** One unsent settlement's release child: its write carries the send that child was started for,
 *  and only the writer's applied rejection of that send (or of a later attempt of its waiting
 *  card) releases the warning the child held. */
export type StructuredAgentSessionOpeningCapture = {
  readonly input: { openingSend?: string }
  readonly released: (applied: JournalAppliedRejection | null | undefined) => void
}

export function structuredOpeningSendCapture(
  adapter: Adapter,
  sessionId: string,
  child: Child | null | undefined
): StructuredAgentSessionOpeningCapture {
  const generation = child?.generation ?? null
  const startedFor = generation === null ? undefined : child?.startedFor
  return {
    input: startedFor === undefined ? {} : { openingSend: startedFor },
    released: (applied) => {
      if (child && startedFor !== undefined && generation !== null && applied) {
        adapter.releaseOpeningNotice?.(sessionId, child.fence, generation, applied.opening)
      }
    }
  }
}

/** The child a handover may release: its own binding while still current, or, before the
 *  continuation rebinds, the child its own start claim published for this exact send. */
export function structuredOpeningReleaseChild(
  current: StructuredAgentSessionProviderChild | null | undefined,
  binding: StructuredAgentSessionProviderChild,
  claimed: readonly StructuredAgentSessionProviderChildIdentity[] | undefined,
  send: Pick<AgentJournalSubmission, 'clientMessageId'>
): StructuredAgentSessionProviderChild | null {
  if (!current || current.close) {
    return null
  }
  if (current === binding) {
    return current
  }
  return current.startedFor === send.clientMessageId &&
    claimed?.some((child) => sameProviderChild(child, current)) === true
    ? current
    : null
}

/** The handover a delivery run is still preparing: a throw it raises fails that exact send, never
 *  a guess at the oldest queued one. */
export class StructuredAgentSessionPreparingHandover {
  private current: {
    child: StructuredAgentSessionProviderChild
    send: AgentJournalSubmission
  } | null = null

  constructor(
    private readonly adapter: Adapter,
    private readonly sessionId: string
  ) {}

  begin(child: StructuredAgentSessionProviderChild, send: AgentJournalSubmission): void {
    this.current = { child, send }
  }

  end(): void {
    this.current = null
  }

  /** For the failure settlement of `selected`, only when it is the send that threw and its child
   *  is still the session's. */
  failing(
    selected: Pick<AgentJournalSubmission, 'clientMessageId'> | undefined,
    child: StructuredAgentSessionProviderChild | null | undefined
  ): StructuredAgentSessionOpeningCapture | undefined {
    const failed = this.current
    return failed && selected?.clientMessageId === failed.send.clientMessageId
      ? structuredOpeningSendCapture(
          this.adapter,
          this.sessionId,
          child === failed.child ? child : null
        )
      : undefined
  }
}
