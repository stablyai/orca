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
  readonly decodeFailed?: true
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
  const readFailed = read !== null && read.uri === null && !read.decodeFailed

  useEffect(() => {
    if (!client || !hostPath) {
      return
    }
    const controller = new AbortController()
    void readHostChatImage({ client, worktreeId }, hostPath, controller.signal)
      .catch(() => null)
      .then((resolved) => {
        if (!controller.signal.aborted) {
          setHostRead({
            client,
            worktreeId,
            path: hostPath,
            uri: resolved !== null && isRenderableImageUri(resolved) ? resolved : null
          })
        }
      })
    return () => controller.abort()
  }, [client, worktreeId, hostPath, retryGeneration])

  useEffect(() => {
    if (!client || !readFailed) {
      return
    }
    return client.onStateChange((state) => {
      if (state === 'connected') {
        setHostRead(null)
        setRetryGeneration((generation) => generation + 1)
      }
    })
  }, [client, readFailed])

  const onError = (): void => {
    if (directUri) {
      setFailedDirectUri(directUri)
    } else if (client && hostPath) {
      setHostRead({ client, worktreeId, path: hostPath, uri: null, decodeFailed: true })
    }
  }

  return { uri, loading, onError }
}
