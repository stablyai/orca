import { useEffect, useState } from 'react'
import type { RuntimeClientTarget } from '#shared/remote-runtime/host-catalog/runtime-client-target'
import { AttachmentOverSizeLimitError } from '#shared/agent-session/agent-session-attachment-paged-read'
import type { NativeChatAttachmentPreviewKind } from '#shared/native-chat/attachments/native-chat-attachment-preview-kind'
import { loadStoredAttachment, type LoadedAttachment } from './native-chat-stored-attachment-load'

type AttachmentPreviewLoadState =
  | { status: 'loading'; bytes: number; total: number }
  | ({ status: 'ready' } & LoadedAttachment)
  | { status: 'error'; error: unknown }
  // A CSV past the grid's limit reads as paged text.
  | { status: 'tooLargeForGrid' }

/** Loads the attachment for its viewer, again after `retry`; a kind with no viewer stays unloaded. */
export function useNativeChatAttachmentPreviewLoad({
  path,
  kind,
  stagedScope,
  target
}: {
  path: string
  kind: NativeChatAttachmentPreviewKind
  stagedScope?: string
  target: RuntimeClientTarget | null
}): { state: AttachmentPreviewLoadState; retry: () => void } {
  const viewable = kind !== 'none'
  const [attempt, setAttempt] = useState(0)
  const [state, setState] = useState<AttachmentPreviewLoadState>({
    status: 'loading',
    bytes: 0,
    total: 0
  })
  useEffect(() => {
    if (!viewable) {
      return
    }
    const controller = new AbortController()
    let mediaUrl: string | null = null
    setState({ status: 'loading', bytes: 0, total: 0 })
    loadStoredAttachment(
      path,
      kind,
      target,
      controller.signal,
      (bytes, total) => !controller.signal.aborted && setState({ status: 'loading', bytes, total }),
      stagedScope
    ).then(
      (loaded) => {
        mediaUrl = loaded.mediaUrl
        if (!controller.signal.aborted) {
          setState({ status: 'ready', ...loaded })
        }
      },
      (error: unknown) =>
        !controller.signal.aborted &&
        setState(
          kind === 'csv' && error instanceof AttachmentOverSizeLimitError
            ? { status: 'tooLargeForGrid' }
            : { status: 'error', error }
        )
    )
    return () => {
      controller.abort()
      if (mediaUrl) {
        URL.revokeObjectURL(mediaUrl)
      }
    }
  }, [attempt, kind, path, stagedScope, target, viewable])

  return { state, retry: () => setAttempt((n) => n + 1) }
}
