import { protocol } from 'electron'
import { PLUGIN_IMAGE_SCHEME } from '../../../shared/plugins/images/plugin-image-url'

export function registerPluginImageProtocol(
  handler: (request: Request) => Promise<Response>
): () => void {
  protocol.handle(PLUGIN_IMAGE_SCHEME, handler)
  return () => {
    protocol.unhandle(PLUGIN_IMAGE_SCHEME)
  }
}
