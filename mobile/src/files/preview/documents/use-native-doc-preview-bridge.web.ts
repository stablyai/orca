import { useCallback, useMemo, useSyncExternalStore } from 'react'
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
  const subscribe = useCallback(
    (listener: () => void) => {
      const stopState = client?.onStateChange(listener)
      const stopPath = client?.onConnectionPathChange(listener)
      return () => {
        stopState?.()
        stopPath?.()
      }
    },
    [client]
  )
  const epoch = useSyncExternalStore(subscribe, () => client?.getConnectedEpoch() ?? null)
  return useMemo(() => {
    if (!client || !granted) {
      return null
    }
    return {
      connected: epoch !== null,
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
  }, [client, epoch, granted])
}
