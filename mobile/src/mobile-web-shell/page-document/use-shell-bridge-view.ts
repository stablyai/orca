import { useCallback, useLayoutEffect, useRef } from 'react'
import type { NativeSyntheticEvent } from 'react-native'
import type { MobileDocPreviewEvent } from '../../../modules/orca-mobile-web-shell/src/doc-preview'
import type { OrcaMobileWebShellViewHandle } from '../../../modules/orca-mobile-web-shell/src/index'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import {
  createShellDocPreview,
  nativeDocPreviewSupported
} from '../native-capabilities/shell-doc-preview'

type MountedView = {
  sessionId: string
  handle: OrcaMobileWebShellViewHandle
  preview: ReturnType<typeof createShellDocPreview> | null
}

export type MobileDocPreviewRequestHandler = (
  event: NativeSyntheticEvent<MobileDocPreviewEvent>
) => void

export function useShellBridgeView(sessionId: string | null, client: RpcClient | null) {
  const mounted = useRef<MountedView | null>(null)
  const clientRef = useRef(client)
  useLayoutEffect(() => {
    clientRef.current = client
    return () => {
      if (mounted.current?.sessionId === sessionId) {
        mounted.current.preview?.revoke()
      }
    }
  }, [client, sessionId])
  const viewRef = useCallback(
    (handle: OrcaMobileWebShellViewHandle | null) => {
      mounted.current?.preview?.dispose()
      mounted.current =
        handle && sessionId
          ? {
              sessionId,
              handle,
              preview: nativeDocPreviewSupported ? createShellDocPreview(handle) : null
            }
          : null
    },
    [sessionId]
  )
  const onDocPreviewRequest = useCallback<MobileDocPreviewRequestHandler>(
    (event) => {
      const view = mounted.current
      if (view && view.sessionId === sessionId) {
        void view.preview?.read(event.nativeEvent, clientRef.current)
      }
    },
    [sessionId]
  )
  return { mounted, viewRef, onDocPreviewRequest }
}
