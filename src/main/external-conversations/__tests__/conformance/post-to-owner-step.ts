// Shared conformance step runner for `post_to_owner` across all desktop connector drivers.
import type { ConnectorReplyJournal } from '../../../connector-cloud/connector-reply-outbox'
import {
  LOCAL_CONNECTOR_CAPABILITIES,
  type LocalConnectorSource
} from '../../../local-connectors/capabilities'
import type { OwnerPlaceTarget } from '../../../local-connectors/chat-adapter'
import { postToOwner } from '../../../local-connectors/post-to-owner'

export async function runPostToOwnerStep(input: {
  source: LocalConnectorSource
  ownerPlace: (botId: string) => Promise<OwnerPlaceTarget | null> | OwnerPlaceTarget | null
  journal: ConnectorReplyJournal
  now: () => number
  botId: string
  postId: string
  text: string
}): Promise<void> {
  const posted = await postToOwner(
    {
      adapters: [
        {
          source: input.source,
          can: LOCAL_CONNECTOR_CAPABILITIES[input.source],
          ownerPlace: input.ownerPlace
        }
      ],
      journal: () => input.journal,
      now: input.now
    },
    { botId: input.botId, postId: input.postId, text: input.text }
  )
  if (!posted.ok) {
    throw new Error(`${input.source} post_to_owner failed: ${posted.message}`)
  }
}
