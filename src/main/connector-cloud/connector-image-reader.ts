import {
  cloudConversation,
  type ConnectorCloudFeature
} from '../../shared/connectors/connector-cloud-contract'
import type {
  ConnectorDeliveryImageReader,
  ReadConnectorImage
} from '../external-conversations/connector-asker-images'
import { postConnectorAction } from './connector-actions'
import type { ConnectorTransport } from './connector-machine'

export function connectorImageReader(transport: ConnectorTransport): ReadConnectorImage {
  return ({ botId, ref, fileId, conversation }, signal) => {
    const about = cloudConversation(conversation)
    return postConnectorAction(
      transport,
      {
        botId,
        verb: 'read',
        ref,
        args: { download: fileId, stream: true },
        ...(about ? { conversation: about } : {})
      },
      signal
    )
  }
}

export function pollImageReader(
  features: ReadonlySet<string> | null,
  transport: ConnectorTransport,
  signal: AbortSignal
): ConnectorDeliveryImageReader | undefined {
  return features?.has('files.direct' satisfies ConnectorCloudFeature)
    ? { signal, read: connectorImageReader(transport) }
    : undefined
}
