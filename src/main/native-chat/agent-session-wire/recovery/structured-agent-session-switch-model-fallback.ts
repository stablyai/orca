import type { AgentSessionRecord } from '../../../../shared/agent-session/lifecycle/agent-session-record'
import {
  activeChatModelFallback,
  sameChatModelFallback,
  type ChatModelFallback
} from '../../../../shared/agent-session/options/model-fallback/chat-model-fallback'
import type { ModelFallbackDeps } from '../../../providers/accounts/automatic-switch-model-fallback'
import type { AgentSessionModelFallbackCommand } from '../../../runtime/agent-session/records/agent-session-record-options'

type MarkModelFallback = ModelFallbackDeps['mark']
export type SwitchModelFallbackMarker = MarkModelFallback &
  Pick<ModelFallbackDeps, 'holds'> & { settle: () => Promise<unknown> }

type MarkerHost = {
  deps: {
    store: {
      getRecord: (id: string) => AgentSessionRecord | null
      updateRecord: (id: string, command: AgentSessionModelFallbackCommand) => Promise<unknown>
    }
    logger: { warn: (message: string, context: { scope: string; error: unknown }) => void }
  }
}

/** Saves a chat's move to its fallback model, or takes that move back. A chat changed since its cut
 *  was read (a model pick, say) takes no fallback, and a failed write counts as not saved. A
 *  take-back the store refused is kept and tried again by `settle`; until it is done, `holds`
 *  counts that fallback as gone. */
export function switchModelFallbackMarker(
  host: () => MarkerHost | null,
  now: () => number = Date.now
): SwitchModelFallbackMarker {
  const owed = new Map<string, ChatModelFallback>()
  const failed = (error: unknown) => {
    host()?.deps.logger.warn('saving a model fallback failed', {
      scope: 'chat-model-fallback',
      error
    })
    return false
  }
  const update = async (id: string, command: AgentSessionModelFallbackCommand) => {
    const store = host()?.deps.store
    if (!store) {
      throw new Error('No structured session host')
    }
    return store.updateRecord(id, command)
  }
  const takeBack = (id: string, fallback: ChatModelFallback) => {
    owed.set(id, fallback)
    return update(id, { kind: 'model-fallback-end', fallback, now: now() }).then(
      () => owed.delete(id),
      failed
    )
  }
  return Object.assign(
    (...[cut, fallback, end]: Parameters<MarkModelFallback>) =>
      end
        ? takeBack(cut.id, fallback)
        : update(cut.id, {
            kind: 'model-fallback',
            fallback,
            unchangedSince: cut.record.updatedAt,
            now: fallback.at
          }).then(Boolean, failed),
    {
      settle: () => Promise.all([...owed].map(([id, fallback]) => takeBack(id, fallback))),
      holds: ({ id }: { id: string }, fallback: ChatModelFallback) => {
        const live = host()?.deps.store.getRecord(id)
        const current = live && activeChatModelFallback(live)
        return !owed.has(id) && !!current && sameChatModelFallback(current, fallback)
      }
    }
  )
}
