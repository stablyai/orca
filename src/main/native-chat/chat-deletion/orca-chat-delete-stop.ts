import type { AgentSessionRecord } from '../../../shared/agent-session/lifecycle/agent-session-record'
import { closeStructuredAgentSessionChild } from '../../runtime/agent-session/lifecycle/structured-agent-session-close'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import type { getStructuredAgentSessionHost } from '../agent-session-wire/host/structured-agent-session-registry'
import {
  keptProviderRelay,
  stopListedDedicatedProviderRelay
} from '../../provider-relay/app-provider-relays'
import { providerRelayPlacedRun } from '../../provider-relay/provider-relay-placed-records'
import { codexPooledRunFromRecord } from '../../codex/app-server/shared-servers/codex-shared-server-kept-runs'
import { holdClosedStructuredAgentSessionSends } from '../agent-session-wire/delivery/structured-agent-session-queued-pause'
import { withdrawUnsettledQueuedMessages } from '../agent-session-wire/delivery/structured-agent-session-queued-stop'
import { queuedByPersonInOrca } from '../agent-session-journal/queued-messages/queued-message-table'

type ChatHost = NonNullable<ReturnType<typeof getStructuredAgentSessionHost>>

function codexRootThreadIds(record: AgentSessionRecord): string[] {
  return [
    ...new Set(
      record.providerHandleChain.map((link) => link.handle.nativeId).filter((id) => id.length > 0)
    )
  ]
}

/** Pauses the queue before stopping the provider so stopping a turn cannot dispatch it. Mail, automation
 *  and connector cards are withdrawn, which settles their senders; a person's text has no other copy,
 *  so it stays, paused, until the delete commits. */
async function holdQueuedFollowUpsForDelete(host: ChatHost, sessionId: string): Promise<void> {
  await withdrawUnsettledQueuedMessages(host, sessionId, {
    before: (journal) =>
      holdClosedStructuredAgentSessionSends(host.deps, sessionId, journal, { mark: 'always' }),
    matches: (card) => !queuedByPersonInOrca(card) || card.body.connectorDelivery !== undefined
  })
}

/** Stops each session of the chat, holding queued follow-ups first and covering unopened kept Codex runs,
 *  and closes its tab in every person's list on every client: a deleted chat can't stay open anywhere. */
export async function stopChat(
  runtime: OrcaRuntimeService,
  host: ChatHost,
  records: readonly AgentSessionRecord[]
): Promise<boolean> {
  for (const { sessionId } of records) {
    if (host.hasSession(sessionId)) {
      await holdQueuedFollowUpsForDelete(host, sessionId)
    }
  }
  for (const record of records) {
    const { sessionId } = record
    if (
      host.hasSession(sessionId) ||
      host.isSessionTabVisible(sessionId) ||
      runtime.chatTabPeople(sessionId).length > 1
    ) {
      if (record.provider === 'codex') {
        const rootThreadIds = codexRootThreadIds(host.deps.store.getRecord(sessionId) ?? record)
        await host.serialize(sessionId, async () => {
          await host.deps.adapter.prepareChatDelete?.(sessionId, rootThreadIds)
        })
      }
      const closed = await closeStructuredAgentSessionChild(sessionId, {
        evictedBy: 'chat-delete',
        runtime,
        chatGone: true,
        skipBotHandover: true
      })
      if (!closed.stopped) {
        console.warn('[chat-delete] could not stop the chat', closed.reason)
        return false
      }
    }
    if (record.provider === 'codex') {
      const current = host.deps.store.getRecord(sessionId) ?? record
      const pooledRun = codexPooledRunFromRecord(current)
      if (pooledRun) {
        const pool = await import('../../codex/app-server/shared-servers/codex-shared-server-pool')
        const stopped = await pool.sharedCodexServerPool().stopKeptChat({
          sessionId,
          run: pooledRun,
          rootThreadIds: codexRootThreadIds(current)
        })
        if (!stopped) {
          console.warn('[chat-delete] could not stop kept Codex chat on shared server', sessionId)
          return false
        }
      } else if (providerRelayPlacedRun(current) || keptProviderRelay(sessionId)) {
        const stopped = await stopListedDedicatedProviderRelay(sessionId)
        if (!stopped) {
          console.warn('[chat-delete] could not stop kept dedicated Codex chat', sessionId)
          return false
        }
      }
    }
  }
  return true
}
