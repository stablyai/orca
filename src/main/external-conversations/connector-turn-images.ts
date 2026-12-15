// A request's images for its turn, each connector's own way, all into the attachment store.
import type { ConnectorCloudFeature } from '../../shared/connector-cloud-features'
import { cloudConversation } from '../../shared/connectors/connector-cloud-contract'
import { postConnectorAction } from '../connector-cloud/connector-actions'
import type { ConnectorTransport } from '../connector-cloud/connector-machine'
import { getAgentSessionAttachmentStore } from '../native-chat/agent-session-attachments/agent-session-attachment-store-registry'
import { larkAskerImages } from '../lark/lark-saved-images'
import { telegramAskerImages } from '../telegram/telegram-asker-images'
import {
  askerImagesBySource,
  connectorAskerImages,
  type AskerImages
} from './connector-asker-images'

async function storeAskerImage(name: string, bytes: Buffer): Promise<string> {
  const attachments = getAgentSessionAttachmentStore()
  if (!attachments) {
    throw new Error('no attachment store')
  }
  return await attachments.storeFile(name, bytes)
}

/** Slack's through the cloud a bot's own `read --download` goes through; Telegram's from the files
 *  its connector saved when the message arrived. */
export function connectorTurnImages(sources: {
  cloud: () => (ConnectorTransport & { cloudFeatures(): ReadonlySet<string> | null }) | null
}): AskerImages {
  return askerImagesBySource({
    lark: larkAskerImages,
    telegram: telegramAskerImages({ store: storeAskerImage }),
    other: connectorAskerImages({
      read: async ({ botId, ref, fileId, conversation }, imageSignal) => {
        const cloud = sources.cloud()
        const about = cloudConversation(conversation)
        // A cloud that can't stream a file leaves it to the agent's own download.
        if (!cloud?.cloudFeatures()?.has('files.direct' satisfies ConnectorCloudFeature)) {
          return null
        }
        return await postConnectorAction(
          cloud,
          {
            botId,
            verb: 'read',
            ref,
            args: { download: fileId, stream: true },
            ...(about ? { conversation: about } : {})
          },
          imageSignal
        )
      },
      store: storeAskerImage
    })
  })
}
