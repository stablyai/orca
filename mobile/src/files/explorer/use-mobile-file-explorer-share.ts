import { useCallback, useLayoutEffect, useRef, useState } from 'react'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { FileShareRefusedError } from '../../platform/file-sharing/file-sharer-contract'
import { useFileSharer } from '../../platform/file-sharing/file-sharer'
import { triggerError } from '../../platform/haptics/haptics'
import type { TreeNode } from './file-tree'

type SharedNode = Pick<TreeNode, 'name' | 'relativePath'>

/** Share for a file row: the shell downloads it, then opens the system share sheet. Null on shells without it. Save video takes the same slot, so only one runs. */
export function useMobileFileExplorerShare(
  /** The workspace or file shown; switching it abandons an in-flight share. */
  scope: string | null,
  worktreeId: string,
  showToast?: (message: string) => void,
  onVideoAbandoned?: () => void
) {
  const t = useMobileTranslation()
  const sharer = useFileSharer()
  const [sharing, setSharing] = useState<string | null>(null)
  const [savingVideo, setSavingVideo] = useState(false)
  const [failure, setFailure] = useState<{
    message: string
    retryable: boolean
    /** Set when a video save failed: what its Retry runs once saved. */
    onVideoSaved: (() => void) | null
  } | null>(null)
  const pending = useRef<{ cancel: () => void; onAbandon?: () => void } | null>(null)

  const run = (node: SharedNode, onDone?: () => void, onVideoSaved: (() => void) | null = null) => {
    const send = onVideoSaved ? sharer?.saveVideo : sharer?.share
    if (!sharer || !send || !worktreeId || pending.current) {
      return
    }
    const attempt = onVideoSaved
      ? { cancel: sharer.cancelVideoSave, onAbandon: onVideoAbandoned }
      : { cancel: sharer.cancel }
    pending.current = attempt
    setFailure(null)
    setSharing(node.relativePath)
    setSavingVideo(onVideoSaved !== null)
    void send({ worktreeId, relativePath: node.relativePath }).then(
      () => {
        if (pending.current === attempt) {
          pending.current = null
          setSharing(null)
          onDone?.()
        }
      },
      (error: unknown) => {
        if (pending.current !== attempt) {
          return
        }
        pending.current = null
        setSharing(null)
        triggerError()
        const refused = error instanceof FileShareRefusedError
        const message = refused
          ? error.message
          : onVideoSaved
            ? t('files.filePreviewShare.saveVideoFailed', "Couldn't save video")
            : t('files.fileExplorerRowActions.shareFailed', "Couldn't share {{name}}", {
                name: node.name
              })
        if (showToast) {
          showToast(message)
        } else {
          setFailure({ message, retryable: !refused, onVideoSaved })
        }
      }
    )
  }

  const cancel = useCallback(() => {
    const attempt = pending.current
    if (attempt) {
      pending.current = null
      setSharing(null)
      attempt.cancel()
    }
  }, [])

  useLayoutEffect(
    () => () => {
      const onAbandon = pending.current?.onAbandon
      cancel()
      setFailure(null)
      onAbandon?.()
    },
    [cancel, scope, worktreeId]
  )

  return sharer && worktreeId
    ? {
        sharing,
        savingVideo,
        failure,
        share: (node: SharedNode, onShown?: () => void) => run(node, onShown),
        saveVideo: sharer.saveVideo
          ? (node: SharedNode, onSaved: () => void) => run(node, onSaved, onSaved)
          : null,
        cancel
      }
    : null
}
