import type React from 'react'
import { useCallback, useEffect, useRef } from 'react'
import type { FileSearchResultOwner } from '@/lib/files/search/file-search-result-owner'
import type {
  SearchFileResult,
  SearchMatch
} from '../../../../../../shared/file-search/code-search-types'
import { cancelRevealFrame, openMatchResult } from '../content-search/search-match-open'
import { useExplorerOpenFile } from '../navigation/file-explorer-workspace'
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
  const openFile = useExplorerOpenFile()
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
      resultOwner,
      resultQuery,
      setMarkdownViewMode,
      setPendingEditorReveal
    ]
  )
}
