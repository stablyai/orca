import { useCallback, useEffect, useRef, useState } from 'react'
import { useFocusEffect } from 'expo-router'
import { onPageAppInactive } from '../../mobile-web-shell/bridge/page-lifecycle/bridge-app-inactive'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import {
  FileShareRefusedError,
  type SharedHostFile
} from '../../platform/file-sharing/file-sharer-contract'
import { useFileSharer } from '../../platform/file-sharing/file-sharer'
import { triggerError } from '../../platform/haptics/haptics'
import type { TreeNode } from './file-tree'

/** Share for a file row: the shell downloads it, then opens the system share sheet. Null on shells without it. */
export function useMobileFileExplorerShare(
  /** The workspace shown; a share started in another is abandoned. */
  scope: string,
  worktreeId: string,
  showToast: (message: string) => void
) {
  const t = useMobileTranslation()
  const sharer = useFileSharer()
  // The row whose file is downloading; its sheet row spins until the share sheet is up.
  const [sharing, setSharing] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [, refreshActions] = useState(0)
  const scopeRef = useRef({ key: scope, generation: 0 })
  if (scopeRef.current.key !== scope) {
    scopeRef.current = { key: scope, generation: 0 }
  }
  const scopeToken = scopeRef.current
  const renderedGeneration = scopeToken.generation
  const pending = useRef<{ scope: typeof scopeToken } | null>(null)
  const active = useRef(true)

  const share = (
    node: Pick<TreeNode, 'name' | 'relativePath'>,
    onShown: () => void,
    /** A host file outside the workspace: shared through its grant instead of its relative path. */
    grant?: { absolutePath: string; grantId: string }
  ) => {
    if (
      !sharer ||
      pending.current ||
      (grant && !sharer.canShareGrantedFiles) ||
      !active.current ||
      scopeToken.generation !== renderedGeneration ||
      scopeRef.current !== scopeToken
    ) {
      return
    }
    const file: SharedHostFile = grant
      ? { worktreeId, ...grant }
      : { worktreeId, relativePath: node.relativePath }
    const attempt = { scope: scopeToken }
    pending.current = attempt
    setError(null)
    setSharing(node.relativePath)
    void sharer.share(file).then(
      () => {
        if (pending.current === attempt) {
          pending.current = null
          setSharing(null)
          onShown()
        }
      },
      (error: unknown) => {
        // A cancelled share ends quietly: the user backed out of it.
        if (pending.current !== attempt) {
          return
        }
        pending.current = null
        setSharing(null)
        triggerError()
        const message =
          error instanceof FileShareRefusedError
            ? error.message
            : t('files.fileExplorerRowActions.shareFailed', "Couldn't share {{name}}", {
                name: node.name
              })
        setError(message)
        showToast(message)
      }
    )
  }

  // Leaving Files (another dock tab, a closed bot sheet) or showing another workspace abandons a
  // download as closing the sheet does.
  const sharerRef = useRef(sharer)
  useEffect(() => {
    sharerRef.current = sharer
  })
  useEffect(
    () => () => {
      scopeToken.generation++
      if (pending.current?.scope === scopeToken) {
        pending.current = null
        setSharing(null)
        sharerRef.current?.cancel()
      }
    },
    [scopeToken]
  )

  // Closing the sheet while the file downloads abandons it, so no share sheet opens later.
  const cancel = () => {
    setError(null)
    scopeToken.generation++
    refreshActions((version) => version + 1)
    if (pending.current?.scope === scopeToken) {
      pending.current = null
      setSharing(null)
      sharer?.cancel()
    }
  }

  const cancelRef = useRef(cancel)
  useEffect(() => {
    cancelRef.current = cancel
  })
  useFocusEffect(
    useCallback(() => {
      active.current = true
      return () => {
        active.current = false
        cancelRef.current()
      }
    }, [])
  )
  useEffect(() => onPageAppInactive(() => cancelRef.current()), [])

  return sharer
    ? { sharing, error, share, cancel, canShareGrantedFiles: sharer.canShareGrantedFiles }
    : null
}
