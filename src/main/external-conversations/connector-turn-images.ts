// A request's images for its turn, each connector's own way, all into the attachment store.
import type { ConnectorCloudFeature } from '../../shared/connector-cloud-features'
import { cloudConversation } from '../../shared/connectors/connector-cloud-contract'
import { postConnectorAction } from '../connector-cloud/connector-actions'
import type { ConnectorTransport } from '../connector-cloud/connector-machine'
import { getAgentSessionAttachmentStore } from '../native-chat/agent-session-attachments/agent-session-attachment-store-registry'
import { weixinAskerImages } from '../weixin/weixin-asker-images'
import { connectorAskerImages, type AskerImages } from './connector-asker-images'

async function storeAskerImage(name: string, bytes: Buffer): Promise<string> {
  const attachments = getAgentSessionAttachmentStore()
  if (!attachments) {
    throw new Error('no attachment store')
  }
  return await attachments.storeFile(name, bytes)
}

/** Cloud connectors fetch turn images through Orca Cloud's `read --download`; local connectors pass
 *  their already-saved `images` directly on `ConnectorMessage`. WeChat arrives as a local connector
 *  whose own saved files are the images. */
export function connectorTurnImages(sources: {
  cloud: () => (ConnectorTransport & { cloudFeatures(): ReadonlySet<string> | null }) | null
}): AskerImages {
  const byCloud = connectorAskerImages({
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
  const weixin = weixinAskerImages({ store: storeAskerImage })
  return (request) => (request.conversation.source === 'weixin' ? weixin : byCloud)(request)
}
