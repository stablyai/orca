// Starts the process's thread status lines: they follow every connector call and every read of a
// linked chat's workers from here on.
import type { Bot } from '../../../shared/bot-types'
import { installSentConnectorCalls } from '../../connector-cloud/connector-sent-calls'
import { installConversationWorkersWatcher } from '../external-conversation-worker-view'
import { getStructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { usageLimitOf } from '../../native-chat/agent-session-wire/recovery/structured-agent-session-host-background'
import {
  conversationRecordReader,
  createCanonicalSessionResolver
} from '../../runtime/orchestration/addressing/session-lineage/structured-session-lineage'
import { ThreadStatus } from './thread-status'
import type { ThreadStatusDeps } from './thread-status-deps'

export function startThreadStatus(
  deps: Omit<ThreadStatusDeps, 'runningTurn' | 'botRefused' | 'usageLimitOf'> & {
    store: ThreadStatusDeps['store'] & { getBots?: () => readonly Bot[] }
  },
  seam: () => { replyTarget: (paneKey: string) => { turnId: number | null } | null } | null
): ThreadStatus {
  // Kept while the store's lineage revision holds: it moves on every commit that removes a record or
  // changes one's `/clear` pointer, so each `/clear` is walked once, not on every read.
  let canonical: { revision: object; resolve: (sessionId: string) => string } | null = null
  const status = new ThreadStatus({
    ...deps,
    runningTurn: (paneKey) => seam()?.replyTarget(paneKey)?.turnId ?? null,
    botRefused: (botId) => {
      const bots = deps.store.getBots?.()
      const bot = bots?.find((candidate) => candidate.id === botId)
      return bots !== undefined && (!bot || bot.paused)
    },
    usageLimitOf: (sessionId) => {
      const host = getStructuredAgentSessionHost()
      if (!host) {
        return null
      }
      const revision = host.deps.store.lineageRevision?.()
      if (!revision || canonical?.revision !== revision) {
        const resolve = createCanonicalSessionResolver(conversationRecordReader(host.deps.store))
        canonical = revision ? { revision, resolve } : null
        return usageLimitOf(host, resolve(sessionId))
      }
      return usageLimitOf(host, canonical.resolve(sessionId))
    }
  })
  installSentConnectorCalls((path, body, result) => status.observed(path, body, result))
  installConversationWorkersWatcher(status)
  return status
}
