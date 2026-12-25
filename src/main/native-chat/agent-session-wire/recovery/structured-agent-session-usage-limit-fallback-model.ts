// The model side of a fallback move: where the chat ran, and keeping the model it moved to.
import type { AgentSessionRecord } from '../../../../shared/agent-session/lifecycle/agent-session-record'
import { fallbackEntryTarget } from '../../../../shared/settings/fallback-agent-entries'
import type { UsageLimitContinueDeps } from './structured-agent-session-usage-limit-continue-deps'
import type {
  UsageLimitFallbackEntry,
  UsageLimitFallbackFrom
} from './structured-agent-session-usage-limit-fallback-types'

/** What the chat runs on before its move: its agent, and the model and effort it chose. */
export function runsOnEntry(record: AgentSessionRecord): UsageLimitFallbackFrom {
  const { model, effort } = record.options ?? {}
  return {
    agent: record.provider,
    ...(model ? { model } : {}),
    ...(model && effort ? { effort } : {})
  }
}

/** A move to another model of the same agent saves that model on the chat, so its next turn and
 *  next move start from it; a person's change since the move wins. */
export async function keepMovedModel(
  deps: Pick<UsageLimitContinueDeps, 'host' | 'now'>,
  sessionId: string,
  to: UsageLimitFallbackEntry,
  before: AgentSessionRecord['options']
): Promise<void> {
  const { store } = deps.host
  const current = store.getRecord(sessionId)
  if (!current || current.provider !== to.agent || !to.model || !store.replaceSessionOptions) {
    return
  }
  const moved = fallbackEntryTarget(to).options
  if (!sameModel(current.options, before) && !sameModel(current.options, moved)) {
    return
  }
  const { model: _model, effort: _effort, ...rest } = current.options ?? {}
  await store
    .replaceSessionOptions({
      sessionId,
      fence: current.lease.runtimeFence,
      options: { ...rest, ...moved },
      now: Math.max(deps.now(), current.updatedAt + 1),
      expectedUpdatedAt: current.updatedAt,
      expectedOptions: current.options ?? {}
    })
    .catch((error: unknown) => {
      deps.host.logger.warn('usage-limit fallback could not keep the moved model', {
        scope: 'usage-limit-continue',
        sessionId,
        error
      })
    })
}

function sameModel(
  a: Record<string, string> | undefined,
  b: Record<string, string> | undefined
): boolean {
  return a?.model === b?.model && a?.effort === b?.effort
}
