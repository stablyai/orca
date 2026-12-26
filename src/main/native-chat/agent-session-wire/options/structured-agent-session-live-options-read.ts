import {
  withinAgentModelCatalogRead,
  type AgentModelCatalogReadOperation
} from '../../agent-model-catalog/agent-model-catalog-operation'
import { journalOpenReadRefusal } from '../../agent-session-journal/replay/journal-open-failure'
import type { StructuredAgentSessionMutationContext } from '../operations/structured-agent-session-mutation-context'
import { structuredAgentSessionCatalogScopeOwned } from './structured-agent-session-catalog-reads'

export type StructuredAgentSessionLiveOptionsContext = Pick<
  StructuredAgentSessionMutationContext,
  'deps' | 'serialize' | 'openConversation'
> &
  Partial<Pick<StructuredAgentSessionMutationContext, 'deliveryOrder'>>

/** The running child's answer and the session's catalog scope, read under one serialization.
 *  With `allowJoin`, a child still applying options returns `pending` to await outside it. */
export function readStructuredAgentSessionLiveOptions(
  context: StructuredAgentSessionLiveOptionsContext,
  sessionId: string,
  operation: AgentModelCatalogReadOperation | undefined,
  allowJoin: boolean
) {
  const { deps } = context
  return context.serialize(sessionId, async () => {
    const session = await context.openConversation(sessionId).catch((error: unknown) => {
      throw journalOpenReadRefusal(error, deps.logger, sessionId)
    })
    const child = session?.child?.phase === 'starting' ? null : session?.child
    if (child && !deps.adapter.readOptions) {
      throw new Error('structured_agent_session_options_unsupported')
    }
    const pending = child && allowJoin ? context.deliveryOrder?.optionsReady(sessionId) : undefined
    if (pending) {
      return { pending, records: undefined, options: null, child }
    }
    const options = child
      ? await deps.adapter.readOptions?.({ sessionId, fence: child.fence })
      : undefined
    const readScope = () =>
      structuredAgentSessionCatalogScopeOwned(
        deps,
        { agent: deps.store.getConversation(sessionId)?.provider ?? '', sessionId },
        session ?? undefined
      )
    const records = deps.modelCatalog
      ? operation
        ? await withinAgentModelCatalogRead(operation, readScope)
        : await readScope()
      : undefined
    return { pending: undefined, records, options: options ?? null, child }
  })
}
