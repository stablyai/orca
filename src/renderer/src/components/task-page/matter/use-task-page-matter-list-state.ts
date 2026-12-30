/** Local patch (item 188): Matter task page list, detail and write-back state. */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { TaskPageGroups } from '../task-page-groups'
import {
  matterGetIssue,
  matterListIssues,
  matterListMembers,
  matterListProjects
} from '@/runtime/matter/runtime-matter-client'
import type {
  MatterIssue,
  MatterIssueActivityPage,
  MatterMember,
  MatterProject
} from '#shared/matter/matter-types'
import { useTaskSearchDebouncedApply } from '../use-task-search-debounced-apply'
import { useMatterIssueMutations } from './use-matter-issue-mutations'

const MATTER_PAGE_SIZE = 50

type MatterPageOutcome =
  | { ok: true; issues: MatterIssue[]; hasMore: boolean; nextCursor: string | null }
  | { ok: false; error: string }

async function fetchMatterPage(
  sourceContext: TaskPageGroups['sourceHosts']['matterTaskSourceContext'],
  args: { projectId: string | null; search: string | null; cursor: string | null }
): Promise<MatterPageOutcome> {
  try {
    const result = await matterListIssues({ ...args, limit: MATTER_PAGE_SIZE }, sourceContext)
    return result.ok
      ? { ok: true, issues: result.issues, hasMore: result.hasMore, nextCursor: result.nextCursor }
      : { ok: false, error: result.error }
  } catch (caught) {
    return {
      ok: false,
      error: caught instanceof Error ? caught.message : 'Failed to load Matter issues.'
    }
  }
}

export function useTaskPageMatterListState(
  groups: Pick<TaskPageGroups, 'providerStatus' | 'sourceState' | 'sourceHosts' | 'resumeState'>
) {
  const { matterConnected } = groups.providerStatus
  const { taskSource } = groups.sourceState
  const { matterTaskSourceContext } = groups.sourceHosts
  const { taskResumeApplied } = groups.resumeState
  const [issues, setIssues] = useState<MatterIssue[]>([])
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [searchInput, setSearchInput] = useState('')
  const [appliedSearch, setAppliedSearch] = useState('')
  const [projectId, setProjectId] = useState<string | null>(null)
  const [projects, setProjects] = useState<MatterProject[]>([])
  const [hasMore, setHasMore] = useState(false)
  const [nextCursor, setNextCursor] = useState<string | null>(null)
  const [refreshNonce, setRefreshNonce] = useState(0)
  const [selectedIssueId, setSelectedIssueId] = useState<string | null>(null)
  const [detail, setDetail] = useState<{
    issue: MatterIssue
    activity: MatterIssueActivityPage
  } | null>(null)
  const [detailLoading, setDetailLoading] = useState(false)
  const [detailError, setDetailError] = useState<string | null>(null)
  const [members, setMembers] = useState<MatterMember[]>([])
  const mountedRef = useRef(true)
  const pageRequestSeqRef = useRef(0)
  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
    }
  }, [])
  useTaskSearchDebouncedApply(searchInput, taskResumeApplied, setAppliedSearch)

  const active = taskSource === 'matter' && matterConnected && taskResumeApplied
  useEffect(() => {
    if (!active) {
      return
    }
    let stale = false
    void matterListProjects(matterTaskSourceContext)
      .then((result) => {
        if (!stale && result.ok) {
          setProjects(result.projects)
        }
      })
      .catch(() => undefined)
    void matterListMembers(matterTaskSourceContext)
      .then((result) => {
        if (!stale && result.ok) {
          setMembers(result.members)
        }
      })
      .catch(() => undefined)
    return () => {
      stale = true
    }
  }, [active, matterTaskSourceContext])

  const loadPage = useCallback(
    async (cursor: string | null, append: boolean): Promise<void> => {
      if (!active) {
        return
      }
      const requestSeq = ++pageRequestSeqRef.current
      setLoading(true)
      setError(null)
      const outcome = await fetchMatterPage(matterTaskSourceContext, {
        projectId,
        search: appliedSearch.trim() || null,
        cursor
      })
      if (!mountedRef.current || requestSeq !== pageRequestSeqRef.current) {
        return
      }
      setLoading(false)
      if (!outcome.ok) {
        setError(outcome.error)
        if (!append) {
          setIssues([])
        }
        setHasMore(false)
        setNextCursor(null)
        return
      }
      setIssues((current) => (append ? [...current, ...outcome.issues] : outcome.issues))
      setHasMore(outcome.hasMore)
      setNextCursor(outcome.nextCursor)
    },
    [active, appliedSearch, matterTaskSourceContext, projectId]
  )

  useEffect(() => {
    if (!active) {
      return
    }
    void loadPage(null, false)
  }, [active, loadPage, refreshNonce])

  useEffect(() => {
    if (!selectedIssueId) {
      setDetail(null)
      setDetailError(null)
      return
    }
    let stale = false
    setDetailLoading(true)
    setDetailError(null)
    void matterGetIssue(selectedIssueId, {}, matterTaskSourceContext)
      .then((result) => {
        if (stale) {
          return
        }
        if (result.ok) {
          setDetail({ issue: result.issue, activity: result.activity })
        } else {
          setDetail(null)
          setDetailError(result.error)
        }
      })
      .catch((caught) => {
        if (!stale) {
          setDetailError(caught instanceof Error ? caught.message : 'Failed to load Matter issue.')
        }
      })
      .finally(() => {
        if (!stale) {
          setDetailLoading(false)
        }
      })
    return () => {
      stale = true
    }
  }, [selectedIssueId, matterTaskSourceContext])

  const loadMore = useCallback(() => {
    if (nextCursor && !loading) {
      void loadPage(nextCursor, true)
    }
  }, [loadPage, loading, nextCursor])

  const refresh = useCallback(() => setRefreshNonce((n) => n + 1), [])

  const applyIssue = useCallback((issue: MatterIssue): void => {
    setIssues((current) => current.map((item) => (item.id === issue.id ? issue : item)))
    setDetail((current) =>
      current && current.issue.id === issue.id ? { ...current, issue } : current
    )
  }, [])

  const mutations = useMatterIssueMutations({
    context: matterTaskSourceContext,
    applyIssue,
    onCreated: useCallback(
      (issue: MatterIssue): void => {
        setIssues((current) =>
          current.some((item) => item.id === issue.id)
            ? current.map((item) => (item.id === issue.id ? issue : item))
            : [issue, ...current]
        )
        setSelectedIssueId(issue.id)
        setDetail({ issue, activity: { items: [] } })
        refresh()
      },
      [refresh]
    )
  })

  const selectedProject = useMemo(
    () => projects.find((project) => project.id === projectId) ?? null,
    [projectId, projects]
  )

  return {
    matterList: {
      issues,
      loading,
      error,
      searchInput,
      setSearchInput,
      appliedSearch,
      setAppliedSearch,
      projectId,
      setProjectId,
      projects,
      selectedProject,
      hasMore,
      loadMore,
      refresh,
      selectedIssueId,
      setSelectedIssueId,
      detail,
      detailLoading,
      detailError,
      members,
      ...mutations
    }
  }
}
