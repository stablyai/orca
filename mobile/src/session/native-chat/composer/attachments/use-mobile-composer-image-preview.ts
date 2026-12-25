import { useEffect, useState } from 'react'
import type { RpcClient } from '../../../../transport/rpc/rpc-client-contract'
import {
  isRenderableImageUri,
  readHostChatImage,
  type MobileNativeChatImageSource
} from '../../visual/mobile-native-chat-image-preview'
import type { PendingNativeChatImage } from './mobile-native-chat-image-attachment'

type HostImageRead = {
  readonly client: RpcClient
  readonly worktreeId: string
  readonly path: string
  readonly uri: string | null
}

/** Resolves a composer thumbnail's URI, reading back from the host when a restored draft lacks one or a local URI fails. */
export function useMobileComposerImagePreview(
  image: PendingNativeChatImage,
  imageSource: MobileNativeChatImageSource | undefined
): {
  readonly uri: string | null
  readonly loading: boolean
  readonly onError: () => void
} {
  const client = imageSource?.client ?? null
  const worktreeId = imageSource?.worktreeId ?? ''
  const [failedDirectUri, setFailedDirectUri] = useState<string | null>(null)
  const [hostRead, setHostRead] = useState<HostImageRead | null>(null)
  const [retryGeneration, setRetryGeneration] = useState(0)

  const directUri =
    isRenderableImageUri(image.previewUri) && failedDirectUri !== image.previewUri
      ? image.previewUri
      : null
  const hostPath = !directUri && client && image.path ? image.path : null
  const read =
    hostPath &&
    client &&
    hostRead?.client === client &&
    hostRead.worktreeId === worktreeId &&
    hostRead.path === hostPath
      ? hostRead
      : null
  const uri = directUri ?? read?.uri ?? null
  const loading = hostPath !== null && read === null

  useEffect(() => {
    if (!client || !hostPath) {
      return
    }
    const controller = new AbortController()
    let settled = false
    let reconnectedWhilePending = false
    const unsubscribeState = client.onStateChange((state) => {
      if (state !== 'connected') {
        reconnectedWhilePending = false
        return
      }
      if (settled) {
        unsubscribeState()
        setHostRead(null)
        setRetryGeneration((generation) => generation + 1)
      } else {
        reconnectedWhilePending = true
      }
    })
    void readHostChatImage({ client, worktreeId }, hostPath, controller.signal)
      .catch(() => null)
      .then((resolved) => {
        if (controller.signal.aborted) {
          return
        }
        const renderable = resolved !== null && isRenderableImageUri(resolved) ? resolved : null
        if (renderable !== null) {
          unsubscribeState()
          setHostRead({ client, worktreeId, path: hostPath, uri: renderable })
          return
        }
        if (reconnectedWhilePending) {
          unsubscribeState()
          setHostRead(null)
          setRetryGeneration((generation) => generation + 1)
          return
        }
        settled = true
        setHostRead({ client, worktreeId, path: hostPath, uri: null })
      })
    return () => {
      controller.abort()
      unsubscribeState()
    }
  }, [client, worktreeId, hostPath, retryGeneration])

  const onError = (): void => {
    if (directUri) {
      setFailedDirectUri(directUri)
    } else if (client && hostPath) {
      setHostRead({ client, worktreeId, path: hostPath, uri: null })
    }
  }

  return { uri, loading, onError }
}
