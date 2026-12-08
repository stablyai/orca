import { AGENT_SESSION_TURN_NOTICE_PRESENTATION } from '../../../../shared/agent-session/journal/agent-session-turn-notice'
import type { ChatModelFallback } from '../../../../shared/agent-session/options/model-fallback/chat-model-fallback'
import { modelFallbackNotice } from '../../../../shared/agent-session/options/model-fallback/chat-model-fallback-notice'
import type {
  AutomaticAccountSwitchResult,
  HostAutomaticAccountSwitchRequest
} from '../../../providers/accounts/automatic-switch-adapter'
import type { StructuredAgentSessionHost } from '../host/structured-agent-session-host'
import type { AgentSessionModelFallbackCommand } from '../../../runtime/agent-session/records/agent-session-record-options'
import { writeStructuredAgentSessionOrcaNote } from '../structured-agent-session-orca-note'
import { isUsageLimitChatOpen } from './structured-agent-session-usage-limit-disposition'

type MarkModelFallback = NonNullable<HostAutomaticAccountSwitchRequest['markModelFallback']>
export type SwitchModelFallbackMarker = MarkModelFallback & { settle: () => Promise<unknown> }

/** Saves a chat's move to its fallback model, or takes that move back. A chat changed since its cut
 *  was read (a model pick, say) takes no fallback, and a failed write counts as not saved. A
 *  take-back the store refused is kept and tried again by `settle`. */
export function switchModelFallbackMarker(
  store: {
    updateRecord: (id: string, command: AgentSessionModelFallbackCommand) => Promise<unknown>
  },
  now: () => number,
  warn: (error: unknown) => void
): SwitchModelFallbackMarker {
  const owed = new Map<string, ChatModelFallback>()
  const failed = (error: unknown) => {
    warn(error)
    return false
  }
  const takeBack = (id: string, fallback: ChatModelFallback) => {
    owed.set(id, fallback)
    return store
      .updateRecord(id, { kind: 'model-fallback-end', fallback, now: now() })
      .then(() => owed.delete(id), failed)
  }
  return Object.assign(
    (...[cut, fallback, end]: Parameters<MarkModelFallback>) =>
      end
        ? takeBack(cut.id, fallback)
        : store
            .updateRecord(cut.id, {
              kind: 'model-fallback',
              fallback,
              unchangedSince: cut.record.updatedAt,
              now: fallback.at
            })
            .then(Boolean, failed),
    { settle: () => Promise.all([...owed].map(([id, fallback]) => takeBack(id, fallback))) }
  )
}

/** Says in each moved chat that it continues on its fallback model. The fallbacks are saved before
 *  the account moves, so a note that fails to write holds nothing up. */
export async function writeSwitchModelFallbackNotes(
  host: Pick<StructuredAgentSessionHost, 'deps' | 'conversation'>,
  moved: Exclude<AutomaticAccountSwitchResult, { reasons: unknown }>,
  warn: (error: unknown) => void
): Promise<void> {
  const to = moved.modelFallback?.to
  for (const chat of moved.modelFallback?.chats ?? []) {
    const from = chat.record.options?.model
    if (to && from && isUsageLimitChatOpen(host.deps.store, chat.id)) {
      await writeStructuredAgentSessionOrcaNote(
        host,
        chat.id,
        `model-fallback:${chat.cut.turnItemId}`,
        {
          kind: 'status',
          text: modelFallbackNotice(chat.record.provider, { from, to }),
          tone: 'notice',
          presentation: AGENT_SESSION_TURN_NOTICE_PRESENTATION
        }
      ).catch(warn)
    }
  }
}
