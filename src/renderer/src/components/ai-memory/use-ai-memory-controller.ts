import { useCallback, useEffect, useState } from 'react'
import { toast } from 'sonner'
import type {
  AiMemoryBootstrapSnapshot,
  AiMemoryMaintenanceAction,
  AiMemoryPageDetail,
  AiMemoryPageSummary,
  AiMemorySearchResult
} from '../../../../shared/ai-memory/ai-memory-types'

export type SelectedMemoryScope = {
  workspace: string
  project: string
  repoId?: string
  label: string
}

export function useAiMemoryController() {
  const [snapshot, setSnapshot] = useState<AiMemoryBootstrapSnapshot | null>(null)
  const [loading, setLoading] = useState(true)
  const [selectedScope, setSelectedScope] = useState<SelectedMemoryScope | null>(null)
  const [pages, setPages] = useState<AiMemoryPageSummary[]>([])
  const [pagesLoading, setPagesLoading] = useState(false)
  const [selectedPagePath, setSelectedPagePath] = useState<string | null>(null)
  const [pageDetail, setPageDetail] = useState<AiMemoryPageDetail | null>(null)
  const [pageLoading, setPageLoading] = useState(false)
  const [searchQuery, setSearchQuery] = useState('')
  const [searchResults, setSearchResults] = useState<AiMemorySearchResult[] | null>(null)
  const [searching, setSearching] = useState(false)
  const [runningMaintenance, setRunningMaintenance] = useState<AiMemoryMaintenanceAction | null>(
    null
  )

  const loadSnapshot = useCallback(async () => {
    setLoading(true)
    try {
      const next = await window.api.aiMemory.getBootstrapSnapshot()
      setSnapshot(next)
      setSelectedScope((current) => {
        if (current) {
          return current
        }
        const firstLinked = next.linkedRepos.find((r) => r.link)
        if (firstLinked?.link) {
          return {
            workspace: firstLinked.link.workspace,
            project: firstLinked.link.project,
            repoId: firstLinked.repoId,
            label: firstLinked.repoName
          }
        }
        const firstProject = next.projects[0]
        if (firstProject) {
          return {
            workspace: firstProject.workspace,
            project: firstProject.project,
            label: firstProject.project
          }
        }
        return null
      })
    } catch (error) {
      toast.error(error instanceof Error ? error.message : String(error))
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    void loadSnapshot()
  }, [loadSnapshot])

  const loadPagesForScope = useCallback(async (scope: SelectedMemoryScope | null) => {
    if (!scope) {
      setPages([])
      setSelectedPagePath(null)
      setPageDetail(null)
      return
    }
    setPagesLoading(true)
    setSearchResults(null)
    try {
      const nextPages = await window.api.aiMemory.listPages({
        workspace: scope.workspace,
        project: scope.project
      })
      setPages(nextPages)
      setSelectedPagePath((prev) =>
        prev && nextPages.some((p) => p.path === prev) ? prev : (nextPages[0]?.path ?? null)
      )
    } catch (error) {
      setPages([])
      setSelectedPagePath(null)
      setPageDetail(null)
      toast.error(error instanceof Error ? error.message : String(error))
    } finally {
      setPagesLoading(false)
    }
  }, [])

  useEffect(() => {
    void loadPagesForScope(selectedScope)
  }, [selectedScope, loadPagesForScope])

  const loadPageDetail = useCallback(
    async (pagePath: string | null) => {
      if (!selectedScope || !pagePath) {
        setPageDetail(null)
        return
      }
      setPageLoading(true)
      try {
        const detail = await window.api.aiMemory.readPage({
          workspace: selectedScope.workspace,
          project: selectedScope.project,
          path: pagePath
        })
        setPageDetail(detail)
      } catch (error) {
        setPageDetail(null)
        toast.error(error instanceof Error ? error.message : String(error))
      } finally {
        setPageLoading(false)
      }
    },
    [selectedScope]
  )

  useEffect(() => {
    void loadPageDetail(selectedPagePath)
  }, [selectedPagePath, loadPageDetail])

  const runSearch = useCallback(
    async (query: string) => {
      const trimmed = query.trim()
      setSearchQuery(query)
      if (!trimmed || !selectedScope) {
        setSearchResults(null)
        return
      }
      setSearching(true)
      try {
        const results = await window.api.aiMemory.search({
          workspace: selectedScope.workspace,
          project: selectedScope.project,
          query: trimmed
        })
        setSearchResults(results)
      } catch (error) {
        toast.error(error instanceof Error ? error.message : String(error))
      } finally {
        setSearching(false)
      }
    },
    [selectedScope]
  )

  const runMaintenance = useCallback(
    async (action: AiMemoryMaintenanceAction) => {
      if (!selectedScope) {
        return
      }
      setRunningMaintenance(action)
      try {
        const result = await window.api.aiMemory.runMaintenance({
          workspace: selectedScope.workspace,
          project: selectedScope.project,
          action
        })
        if (result.ok) {
          toast.success(result.message)
          await loadPagesForScope(selectedScope)
        } else {
          toast.error(result.message)
        }
      } catch (error) {
        toast.error(error instanceof Error ? error.message : String(error))
      } finally {
        setRunningMaintenance(null)
      }
    },
    [selectedScope, loadPagesForScope]
  )

  return {
    snapshot,
    loading,
    selectedScope,
    setSelectedScope,
    pages,
    pagesLoading,
    selectedPagePath,
    setSelectedPagePath,
    pageDetail,
    setPageDetail,
    pageLoading,
    searchQuery,
    setSearchQuery,
    searchResults,
    setSearchResults,
    searching,
    runningMaintenance,
    loadSnapshot,
    loadPagesForScope,
    runSearch,
    runMaintenance
  }
}
