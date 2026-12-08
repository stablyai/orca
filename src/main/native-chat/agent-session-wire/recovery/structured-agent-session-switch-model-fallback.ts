import { AGENT_SESSION_TURN_NOTICE_PRESENTATION } from '../../../../shared/agent-session/journal/agent-session-turn-notice'
import { modelFallbackNotice } from '../../../../shared/agent-session/options/model-fallback/chat-model-fallback-notice'
import type {
  AutomaticAccountSwitchResult,
  HostAutomaticAccountSwitchRequest
} from '../../../providers/accounts/automatic-switch-adapter'
import type { StructuredAgentSessionHost } from '../host/structured-agent-session-host'
import type { StructuredAgentSessionHostDeps } from '../host/structured-agent-session-host-types'
import { writeStructuredAgentSessionOrcaNote } from '../structured-agent-session-orca-note'
import { isUsageLimitChatOpen } from './structured-agent-session-usage-limit-disposition'

/** Saves a chat's move to its fallback model, or takes that move back. A chat changed since its cut
 *  was read (a model pick, say) takes no fallback, and a failed write counts as not saved. */
export function switchModelFallbackMarker(
  store: Pick<StructuredAgentSessionHostDeps['store'], 'updateRecord'>,
  now: () => number,
  warn: (error: unknown) => void
): NonNullable<HostAutomaticAccountSwitchRequest['markModelFallback']> {
  return (cut, fallback, end) =>
    store
      .updateRecord(
        cut.id,
        end
          ? { kind: 'model-fallback-end', fallback, now: now() }
          : {
              kind: 'model-fallback',
              fallback,
              unchangedSince: cut.record.updatedAt,
              now: fallback.at
            }
      )
      .then(Boolean, (error: unknown) => {
        warn(error)
        return false
      })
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
