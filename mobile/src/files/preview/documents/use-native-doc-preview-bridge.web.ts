import { useMemo } from 'react'
import { usePageBridgeClientIfPresent } from '../../../transport/connection/client-context.web'
import {
  BRIDGE_DOC_PREVIEW_VERB,
  docPreviewResultSchema,
  hasMobileDocPreviewGrant,
  type MobileDocPreviewBridge
} from '../../../mobile-web-shell/bridge/native-capabilities/bridge-doc-preview-verb'

export function useNativeDocPreviewBridge(): MobileDocPreviewBridge | null {
  const client = usePageBridgeClientIfPresent()
  const granted = hasMobileDocPreviewGrant(client?.getShellSession()?.grants.native)
  return useMemo(() => {
    if (!client || !granted) {
      return null
    }
    return {
      open: async (source) => {
        const reply = await client.callNativeVerb(BRIDGE_DOC_PREVIEW_VERB, {
          action: 'open',
          ...source
        })
        return docPreviewResultSchema.parse(reply.result).preview
      },
      close: async (grantId) => {
        await client.callNativeVerb(BRIDGE_DOC_PREVIEW_VERB, { action: 'close', grantId })
      }
    }
  }, [client, granted])
}
