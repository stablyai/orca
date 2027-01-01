import type React from 'react'
import { useCallback, useEffect, useRef } from 'react'
import type { FileSearchResultOwner } from '@/lib/files/search/file-search-result-owner'
import type { SearchFileResult, SearchMatch } from '#shared/file-search/code-search-types'
import { cancelRevealFrame, openMatchResult } from '../content-search/search-match-open'
import { useFileExplorerWorkspaceScope } from '../panel/file-explorer-workspace-context'
import { appStoreActions } from '@/store/actions'

/** Opens a text match only when its result generation still belongs to the live draft. */
export function useOpenSearchMatch({
  resultOwner,
  resultQuery,
  liveQueryRef,
  isCurrentOwner
}: {
  resultOwner: FileSearchResultOwner | null
  resultQuery: string
  liveQueryRef: React.RefObject<string>
  isCurrentOwner: (owner: FileSearchResultOwner | null | undefined) => boolean
}): (fileResult: SearchFileResult, match: SearchMatch) => void {
  const explorerScope = useFileExplorerWorkspaceScope()
  const scopedPlacementId = explorerScope?.placementWorkspaceId
  const scopedHostId = explorerScope?.hostId
  const openFile = appStoreActions.openFile
  const setMarkdownViewMode = appStoreActions.setMarkdownViewMode
  const setPendingEditorReveal = appStoreActions.setPendingEditorReveal
  const revealRafRef = useRef<number | null>(null)
  const revealInnerRafRef = useRef<number | null>(null)
  useEffect(
    () => () => {
      cancelRevealFrame(revealRafRef)
      cancelRevealFrame(revealInnerRafRef)
    },
    []
  )
  return useCallback(
    (fileResult: SearchFileResult, match: SearchMatch) => {
      if (resultQuery !== liveQueryRef.current || !isCurrentOwner(resultOwner)) {
        return
      }
      openMatchResult({
        resultOwner,
        fileResult,
        match,
        openFile,
        placementWorkspaceId: scopedPlacementId,
        hostId: scopedHostId,
        setMarkdownViewMode,
        setPendingEditorReveal,
        revealRafRef,
        revealInnerRafRef
      })
    },
    [
      isCurrentOwner,
      liveQueryRef,
      openFile,
      scopedPlacementId,
      scopedHostId,
      resultOwner,
      resultQuery,
      setMarkdownViewMode,
      setPendingEditorReveal
    ]
  )
}
