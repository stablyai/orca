import type React from 'react'
import { useEffect, useLayoutEffect, useRef } from 'react'
import { useAppStore } from '@/store/index'

/** Applies search-selection and Find in Folder seeds to the live draft, then focuses and selects the field. */
export function useCombinedSearchSeed({
  activeWorktreeId,
  seedRequestId,
  focusRequestId,
  query,
  inputRef,
  applySeededQuery,
  applyFiltersSeed,
  applyFocusRequest
}: {
  activeWorktreeId: string | null
  seedRequestId: number | undefined
  focusRequestId: number | undefined
  query: string
  inputRef: React.RefObject<HTMLInputElement | null>
  /** Replaces the draft with a seeded query and searches it at any length. */
  applySeededQuery: (query: string) => void
  /** Find in Folder: text intent for the live draft, rerun with the new include pattern. */
  applyFiltersSeed: (liveQuery: string) => void
  /** Plain Find: text intent, and a scan of a live draft that has none yet. */
  applyFocusRequest: () => void
}): void {
  const liveQueryRef = useRef(query)
  useLayoutEffect(() => {
    liveQueryRef.current = query
  })
  const selectionFrameRef = useRef<number | null>(null)
  useEffect(
    () => () => {
      if (selectionFrameRef.current !== null) {
        cancelAnimationFrame(selectionFrameRef.current)
      }
    },
    []
  )

  // Seeds apply by presence and are consumed, so a reused id after consumption still applies.
  useEffect(() => {
    if (!activeWorktreeId || seedRequestId === undefined) {
      return
    }
    const state = useAppStore.getState()
    const seeded = state.fileSearchStateByWorktree[activeWorktreeId]
    if (seeded?.seedKind === 'query' && seeded.query.trim()) {
      applySeededQuery(seeded.query)
    } else {
      applyFiltersSeed(liveQueryRef.current)
    }
    if (selectionFrameRef.current !== null) {
      cancelAnimationFrame(selectionFrameRef.current)
    }
    selectionFrameRef.current = requestAnimationFrame(() => {
      selectionFrameRef.current = null
      inputRef.current?.focus()
      inputRef.current?.select()
    })
    state.consumeFileSearchSeedRequest(activeWorktreeId, seedRequestId)
  }, [activeWorktreeId, applyFiltersSeed, applySeededQuery, inputRef, seedRequestId])

  // Consumed once so a remount or workspace switch never replays an old focus request.
  useEffect(() => {
    if (activeWorktreeId && focusRequestId !== undefined) {
      applyFocusRequest()
      // Focus only: the caret and selection the user had stay as they were.
      inputRef.current?.focus()
      useAppStore.getState().consumeFileSearchFocusRequest(activeWorktreeId, focusRequestId)
    }
  }, [activeWorktreeId, applyFocusRequest, focusRequestId, inputRef])
}
