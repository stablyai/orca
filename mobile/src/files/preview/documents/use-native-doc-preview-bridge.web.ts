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
      const stopReady = client?.onReady(listener)
      return () => {
        stopState?.()
        stopPath?.()
        stopReady?.()
      }
    },
    [client]
  )
  const epoch = useSyncExternalStore(subscribe, () => client?.getConnectedEpoch() ?? null)
  const sessionId = useSyncExternalStore(
    subscribe,
    () => client?.getShellSession()?.sessionId ?? null
  )
  return useMemo(() => {
    if (!client || !granted || sessionId === null) {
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
      },
      openExternalLink: (url) => client.notifyExternalLink(url)
    }
  }, [client, epoch, granted, sessionId])
}
