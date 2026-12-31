import type { DetailPayload } from '../mobile-tasks-provider-detail-types'
import { groupDetailComments } from './mobile-tasks-item-comments'
import { useCallback, useMemo, useRef, useState } from 'react'

export function useMobileTasksItemState() {
  const [detailPayload, setDetailPayload] = useState<DetailPayload | null>(null)
  const [detailLoading, setDetailLoading] = useState(false)
  const [detailError, setDetailError] = useState('')
  const [detailRefreshSeq, setDetailRefreshSeq] = useState(0)
  // Set only by the user's explicit Refresh and consumed by the load it starts; other reloads read ordinarily.
  const detailRefreshRequested = useRef(false)
  const requestDetailRefresh = useCallback(() => {
    detailRefreshRequested.current = true
    setDetailRefreshSeq((current) => current + 1)
  }, [])
  const [copiedLinkKey, setCopiedLinkKey] = useState<string | null>(null)
  const copiedLinkResetTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const [expandedResolvedCommentGroups, setExpandedResolvedCommentGroups] = useState<Set<string>>(
    () => new Set()
  )
  const detailCommentGroups = useMemo(
    () => groupDetailComments(detailPayload?.comments ?? []),
    [detailPayload?.comments]
  )
  return {
    detailPayload,
    setDetailPayload,
    detailLoading,
    setDetailLoading,
    detailError,
    setDetailError,
    detailRefreshSeq,
    detailRefreshRequested,
    requestDetailRefresh,
    copiedLinkKey,
    setCopiedLinkKey,
    copiedLinkResetTimerRef,
    expandedResolvedCommentGroups,
    setExpandedResolvedCommentGroups,
    detailCommentGroups
  }
}
