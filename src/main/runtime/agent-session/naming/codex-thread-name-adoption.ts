import { runKeyedSerializedOperation } from '#shared/concurrency/keyed-serialized-operations'
import { batchConversationTabTitles } from './conversation-tab-title-batch'
import { normalizeAgentSessionConversationName } from '#shared/agent-session/conversation-naming/agent-session-conversation-name'
import { agentSessionAccountHomePath } from '#shared/agent-session/lifecycle/accounts/agent-session-account-home'
import { agentSessionProviderHandleChainHead } from '#shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle'
import { isNativeLocalLocation } from '#shared/execution-host/execution-host'
import type { StructuredAgentSessionHostDeps } from '../../../native-chat/agent-session-wire/host/structured-agent-session-host-types'

const refreshes = new WeakMap<object, Promise<void>>()

/** A title Codex saved itself (a rename, or its own automatic one: the index holds both alike) names
 *  the chat as any provider's does. The one last seen stays on the record, so it is taken only once. */
export async function adoptCodexThreadNames(
  {
    store,
    conversationNaming
  }: Pick<StructuredAgentSessionHostDeps, 'conversationNaming'> & {
    store: Pick<StructuredAgentSessionHostDeps['store'], 'readOnly' | 'getRecord' | 'updateRecord'>
  },
  sessionIds: readonly string[]
): Promise<void> {
  if (store.readOnly || !conversationNaming) {
    return
  }
  const { readCodexSessionIndexTitles, withCodexSessionIndexTitles } =
    await import('../../../ai-vault/scanners/codex/session-scanner-codex-title-index')
  const adopt = async (): Promise<void> => {
    for (const sessionId of sessionIds) {
      const listed = store.getRecord(sessionId)
      const home = listed && agentSessionAccountHomePath(listed.accountHome)
      if (!home || listed.provider !== 'codex' || !isNativeLocalLocation(listed.location)) {
        continue
      }
      const titles = await readCodexSessionIndexTitles(home)
      // A /clear during the read moves the chat to another thread.
      const record = store.getRecord(sessionId)
      const threadId =
        record && agentSessionProviderHandleChainHead(record.providerHandleChain)?.handle.nativeId
      const title = threadId && normalizeAgentSessionConversationName(titles.get(threadId))
      const seen = record?.providerConversationTitle
      if (!title || (seen?.providerSessionId === threadId && seen.title === title)) {
        continue
      }
      // Codex copies a named source's title onto its fork, so that title on a first read is no rename.
      const source =
        !seen && record?.forkedFrom ? store.getRecord(record.forkedFrom.sessionId) : undefined
      const sourceThreadId =
        source && agentSessionProviderHandleChainHead(source.providerHandleChain)?.handle.nativeId
      const inherited =
        source?.providerConversationTitle?.title === title ||
        (!!sourceThreadId &&
          normalizeAgentSessionConversationName(titles.get(sourceThreadId)) === title)
      if (!inherited) {
        // A changed title after the first read is a rename, not Codex's automatic title.
        await conversationNaming.setProviderName(sessionId, title, {
          explicitRename: seen !== undefined
        })
      }
      await store.updateRecord(sessionId, {
        kind: 'provider-title',
        title: { providerSessionId: threadId, title },
        provider: 'codex',
        now: Date.now()
      })
    }
  }
  // A focus during restore must read the index again after the earlier writes finish.
  await runKeyedSerializedOperation(refreshes, store, () =>
    batchConversationTabTitles(() => withCodexSessionIndexTitles(adopt))
  )
}
