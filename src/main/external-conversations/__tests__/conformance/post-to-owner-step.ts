// Shared conformance step runner for `post_to_owner` across all desktop connector drivers.
import type { ConnectorReplyJournal } from '../../../connector-cloud/connector-reply-outbox'
import type { LocalConnectorSource } from '../../../local-connectors/capabilities'
import type { OwnerPlaceTarget } from '../../../local-connectors/chat-adapter'
import { postToOwner, type PostToOwnerRuntime } from '../../../local-connectors/post-to-owner'
import {
  getStructuredAgentSessionHost,
  setStructuredAgentSessionHost
} from '../../../native-chat/agent-session-wire/host/structured-agent-session-registry'

export async function runPostToOwnerStep(input: {
  source: LocalConnectorSource
  ownerPlace: (botId: string) => Promise<OwnerPlaceTarget | null> | OwnerPlaceTarget | null
  journal: ConnectorReplyJournal
  botId: string
  postId: string
  text: string
}): Promise<void> {
  const prev = getStructuredAgentSessionHost()
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: postToOwner reads only the journal outbox.
  setStructuredAgentSessionHost({
    deps: { store: { connectorReplies: () => input.journal } }
  } as never)
  try {
    const host = {
      ownerPlace: async (botId: string) => input.ownerPlace(botId),
      repliesFilled: () => {}
    }
    const runtime: PostToOwnerRuntime =
      input.source === 'lark'
        ? { larkHost: host }
        : input.source === 'telegram'
          ? { telegramHost: host }
          : { imessageHost: host }
    const posted = await postToOwner(runtime, {
      botId: input.botId,
      postId: input.postId,
      text: input.text
    })
    if (!posted.ok) {
      throw new Error(`${input.source} post_to_owner failed: ${posted.message}`)
    }
  } finally {
    setStructuredAgentSessionHost(prev)
  }
}
