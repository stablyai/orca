import { useCallback, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { useBottomDrawerFollowUp } from '../../components/bottom-drawer/use-bottom-drawer-follow-up'
import { groupDetailComments } from '../item-detail/mobile-tasks-item-comments'
import type { DetailPayload, GitHubDetailPayload } from '../mobile-tasks-provider-detail-types'
import type { ProjectRepoNotInOrcaPrompt } from '../mobile-tasks-project-workspace-types'
import type { GitHubProjectRow } from '../mobile-tasks-view-state-types'
import type { RouteAndItemStateModel } from '../screen-state/use-mobile-tasks-route-and-item-state'

/** The open board row: its details, where its errors show, and the "Not in Orca" prompt it can lead to. */
export function useOpenProjectRow(setError: RouteAndItemStateModel['setError']) {
  const [projectRowItem, setProjectRowItem] = useState<GitHubProjectRow | null>(null)
  const [projectRowDetail, setProjectRowDetail] = useState<DetailPayload | null>(null)
  const [projectRowDetailLoading, setProjectRowDetailLoading] = useState(false)
  const [projectRowDetailError, setProjectRowDetailError] = useState('')
  const [projectRowDetailRefreshSeq, setProjectRowDetailRefreshSeq] = useState(0)
  const [projectRepoNotInOrca, setProjectRepoNotInOrca] =
    useState<ProjectRepoNotInOrcaPrompt | null>(null)
  const openProjectRowId = useRef<string | null>(null)
  const leftProjectRowError = useRef('')
  const projectRowId = projectRowItem?.id ?? null
  useLayoutEffect(() => {
    openProjectRowId.current = projectRowId
    const left = leftProjectRowError.current
    if (projectRowId && left) {
      leftProjectRowError.current = ''
      setError((current) => (current === left ? '' : current))
    }
  }, [projectRowId, setError])
  const isProjectRowOpen = useCallback(
    (row: GitHubProjectRow) => openProjectRowId.current === row.id,
    []
  )
  const reportProjectRowError = useCallback(
    (row: GitHubProjectRow, message: string) => {
      if (isProjectRowOpen(row)) {
        setProjectRowDetailError(message)
        return
      }
      // The row was left, so the list names it; opening a row clears this again.
      const rowName = row.content.number === null ? row.content.title : `#${row.content.number}`
      leftProjectRowError.current = `${rowName}: ${message}`
      setError(leftProjectRowError.current)
    },
    [isProjectRowOpen, setError]
  )
  const patchOpenProjectRowDetail = useCallback(
    (row: GitHubProjectRow, patch: (detail: GitHubDetailPayload) => GitHubDetailPayload) => {
      if (isProjectRowOpen(row)) {
        setProjectRowDetail((current) =>
          current?.provider === 'github' ? patch(current) : current
        )
      }
    },
    [isProjectRowOpen]
  )
  const closeProjectRow = useCallback(() => setProjectRowItem(null), [])
  const clearProjectRowDetail = useCallback(() => {
    setProjectRepoNotInOrca(null)
    setProjectRowDetail(null)
  }, [])
  const projectRowHandoff = useBottomDrawerFollowUp(closeProjectRow)
  // Memoize grouping so detail-text edits do not regroup unchanged comments.
  const projectDetailCommentGroups = useMemo(
    () =>
      groupDetailComments(projectRowDetail?.provider === 'github' ? projectRowDetail.comments : []),
    [projectRowDetail]
  )

  return {
    projectRowItem,
    setProjectRowItem,
    closeProjectRow,
    projectRowHandoff,
    isProjectRowOpen,
    reportProjectRowError,
    patchOpenProjectRowDetail,
    projectRowDetail,
    setProjectRowDetail,
    projectRowDetailLoading,
    setProjectRowDetailLoading,
    projectRowDetailError,
    setProjectRowDetailError,
    projectRowDetailRefreshSeq,
    setProjectRowDetailRefreshSeq,
    clearProjectRowDetail,
    projectDetailCommentGroups,
    projectRepoNotInOrca,
    setProjectRepoNotInOrca
  }
}

export type OpenProjectRow = ReturnType<typeof useOpenProjectRow>
