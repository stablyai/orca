import { useCallback, useLayoutEffect, useRef, useState } from 'react'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { FileShareRefusedError } from '../../platform/file-sharing/file-sharer-contract'
import { useFileSharer } from '../../platform/file-sharing/file-sharer'
import { triggerError } from '../../platform/haptics/haptics'
import type { TreeNode } from './file-tree'

/** Share for a file row: the shell downloads it, then opens the system share sheet. Null on shells without it. */
export function useMobileFileExplorerShare(
  /** The workspace or file shown; switching it abandons an in-flight share. */
  scope: string | null,
  worktreeId: string,
  showToast?: (message: string) => void
) {
  const t = useMobileTranslation()
  const sharer = useFileSharer()
  const [sharing, setSharing] = useState<string | null>(null)
  const [failure, setFailure] = useState<{ message: string; retryable: boolean } | null>(null)
  const pending = useRef<{ cancel: () => void } | null>(null)

  const share = (
    node:
      | Pick<TreeNode, 'name' | 'relativePath'>
      | { name: string; absolutePath: string; grantId: string },
    onShown?: () => void
  ) => {
    if (!sharer || !worktreeId || pending.current) {
      return
    }
    const attempt = { cancel: sharer.cancel }
    pending.current = attempt
    setFailure(null)
    const file =
      'absolutePath' in node
        ? { worktreeId, absolutePath: node.absolutePath, grantId: node.grantId }
        : { worktreeId, relativePath: node.relativePath }
    setSharing('absolutePath' in node ? node.absolutePath : node.relativePath)
    void sharer.share(file).then(
      () => {
        if (pending.current === attempt) {
          pending.current = null
          setSharing(null)
          onShown?.()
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
          : t('files.fileExplorerRowActions.shareFailed', "Couldn't share {{name}}", {
              name: node.name
            })
        if (showToast) {
          showToast(message)
        } else {
          setFailure({ message, retryable: !refused })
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
      cancel()
      setFailure(null)
    },
    [cancel, scope, worktreeId]
  )

  return sharer && worktreeId
    ? { sharing, failure, share, cancel, canShareArtifactZips: sharer.canShareArtifactZips }
    : null
}
