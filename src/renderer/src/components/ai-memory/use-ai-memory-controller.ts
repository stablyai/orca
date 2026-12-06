import { useCallback, useEffect, useMemo, useState } from 'react'
import { toast } from 'sonner'
import type {
  AiMemoryBootstrapSnapshot,
  AiMemoryMaintenanceAction,
  AiMemoryPageDetail,
  AiMemoryPageSummary,
  AiMemorySearchResult
} from '../../../../shared/ai-memory/ai-memory-types'
import type { RuntimeClientTarget } from '../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import {
  getAiMemoryBootstrapSnapshot,
  isAiMemoryUnsupportedOnHostError,
  listAiMemoryPages,
  readAiMemoryPage,
  runAiMemoryMaintenance,
  searchAiMemory
} from '@/runtime/ai-memory/ai-memory-client'
import { runtimeTargetEnvironmentId } from '@/runtime/rpc/targets/runtime-client-target'

export type SelectedMemoryScope = {
  workspace: string
  project: string
  repoId?: string
  label: string
}

export function useAiMemoryController(rawTarget: RuntimeClientTarget, available = true) {
  const envId = runtimeTargetEnvironmentId(rawTarget)
  const target: RuntimeClientTarget = useMemo(
    () => (envId ? { kind: 'environment', environmentId: envId } : { kind: 'local' }),
    [envId]
  )
  const [snapshot, setSnapshot] = useState<AiMemoryBootstrapSnapshot | null>(null)
  const [loading, setLoading] = useState(true)
  const [unsupportedHost, setUnsupportedHost] = useState(false)
  const [connectionError, setConnectionError] = useState<string | null>(null)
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

  const loadSnapshot = useCallback(
    async (resetSelection = false) => {
      if (!available) {
        setLoading(false)
        setSnapshot(null)
        return
      }
      setLoading(true)
      setUnsupportedHost(false)
      setConnectionError(null)
      try {
        const next = await getAiMemoryBootstrapSnapshot(target)
        setSnapshot(next)
        setSelectedScope((current) => {
          if (current && !resetSelection) {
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
        setSnapshot(null)
        setSelectedScope(null)
        if (isAiMemoryUnsupportedOnHostError(error)) {
          setUnsupportedHost(true)
        } else {
          const message = error instanceof Error ? error.message : String(error)
          setConnectionError(message)
          toast.error(message)
        }
      }
      setLoading(false)
    },
    [target, available]
  )

  useEffect(() => {
    setSelectedScope(null)
    setPages([])
    setSelectedPagePath(null)
    setPageDetail(null)
    setSearchQuery('')
    setSearchResults(null)
    void loadSnapshot(true)
  }, [loadSnapshot])

  const loadPagesForScope = useCallback(
    async (scope: SelectedMemoryScope | null) => {
      if (!scope || !available) {
        setPages([])
        setSelectedPagePath(null)
        setPageDetail(null)
        return
      }
      setPagesLoading(true)
      setSearchResults(null)
      try {
        const nextPages = await listAiMemoryPages(target, {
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
      }
      setPagesLoading(false)
    },
    [target, available]
  )

  useEffect(() => {
    void loadPagesForScope(selectedScope)
  }, [selectedScope, loadPagesForScope])

  const loadPageDetail = useCallback(
    async (pagePath: string | null) => {
      if (!selectedScope || !pagePath || !available) {
        setPageDetail(null)
        return
      }
      setPageLoading(true)
      try {
        const detail = await readAiMemoryPage(target, {
          workspace: selectedScope.workspace,
          project: selectedScope.project,
          path: pagePath
        })
        setPageDetail(detail)
      } catch (error) {
        setPageDetail(null)
        toast.error(error instanceof Error ? error.message : String(error))
      }
      setPageLoading(false)
    },
    [selectedScope, target, available]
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
        const results = await searchAiMemory(target, {
          workspace: selectedScope.workspace,
          project: selectedScope.project,
          query: trimmed
        })
        setSearchResults(results)
      } catch (error) {
        toast.error(error instanceof Error ? error.message : String(error))
      }
      setSearching(false)
    },
    [selectedScope, target]
  )

  const runMaintenance = useCallback(
    async (action: AiMemoryMaintenanceAction) => {
      if (!selectedScope) {
        return
      }
      setRunningMaintenance(action)
      try {
        const result = await runAiMemoryMaintenance(target, {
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
      }
      setRunningMaintenance(null)
    },
    [selectedScope, loadPagesForScope, target]
  )

  return {
    snapshot,
    loading,
    unsupportedHost,
    connectionError,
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
