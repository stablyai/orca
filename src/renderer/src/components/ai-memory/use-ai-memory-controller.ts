import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { toast } from 'sonner'
import type {
  AiMemoryBootstrapSnapshot,
  AiMemoryMaintenanceAction,
  AiMemoryPageDetail,
  AiMemoryPageSummary
} from '../../../../shared/ai-memory/ai-memory-types'
import type { RuntimeClientTarget } from '../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import {
  getAiMemoryBootstrapSnapshot,
  isAiMemoryUnsupportedOnHostError,
  listAiMemoryPages,
  readAiMemoryPage,
  runAiMemoryMaintenance
} from '@/runtime/ai-memory/ai-memory-client'
import { runtimeTargetEnvironmentId } from '@/runtime/rpc/targets/runtime-client-target'
import {
  formatErrorMessage,
  pickDefaultMemoryScope,
  scopeKeyOf,
  useAiMemorySearch,
  type SelectedMemoryScope
} from './ai-memory-request-guards'

export type { SelectedMemoryScope }

export function useAiMemoryController(rawTarget: RuntimeClientTarget, available = true) {
  const envId = runtimeTargetEnvironmentId(rawTarget)
  const targetKey = envId ? `env:${envId}` : 'local'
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
  const [pageReloadTick, setPageReloadTick] = useState(0)
  const [runningMaintenance, setRunningMaintenance] = useState<AiMemoryMaintenanceAction | null>(
    null
  )
  const [maintenanceReport, setMaintenanceReport] = useState<{
    action: AiMemoryMaintenanceAction
    output: string
  } | null>(null)
  const {
    searchQuery,
    setSearchQuery,
    searchResults,
    searching,
    clearSearch,
    invalidateSearch,
    runSearch
  } = useAiMemorySearch(target, selectedScope)

  const reqRef = useRef({ bootstrap: 0, pages: 0, detail: 0 })
  const selectionRef = useRef<{ targetKey: string; scopeKey: string; pagePath: string | null }>({
    targetKey,
    scopeKey: '',
    pagePath: null
  })
  useEffect(() => {
    selectionRef.current = {
      targetKey,
      scopeKey: scopeKeyOf(selectedScope),
      pagePath: selectedPagePath
    }
  }, [targetKey, selectedScope, selectedPagePath])

  const loadSnapshot = useCallback(
    async (resetSelection = false) => {
      const id = ++reqRef.current.bootstrap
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
        if (reqRef.current.bootstrap !== id) {
          return
        }
        setSnapshot(next)
        setSelectedScope((cur) => (cur && !resetSelection ? cur : pickDefaultMemoryScope(next)))
      } catch (error) {
        if (reqRef.current.bootstrap !== id) {
          return
        }
        setSnapshot(null)
        setSelectedScope(null)
        if (isAiMemoryUnsupportedOnHostError(error)) {
          setUnsupportedHost(true)
        } else {
          const message = formatErrorMessage(error)
          setConnectionError(message)
          toast.error(message)
        }
      }
      if (reqRef.current.bootstrap === id) {
        setLoading(false)
      }
    },
    [target, available]
  )

  useEffect(() => {
    reqRef.current.pages += 1
    reqRef.current.detail += 1
    clearSearch()
    setSnapshot(null)
    setSelectedScope(null)
    setPages([])
    setSelectedPagePath(null)
    setPageDetail(null)
    void loadSnapshot(true)
  }, [loadSnapshot, clearSearch])

  const loadPagesForScope = useCallback(
    async (scope: SelectedMemoryScope | null, reloadSelectedDetail = false) => {
      const id = ++reqRef.current.pages
      invalidateSearch()
      if (!scope || !available) {
        setPages([])
        setSelectedPagePath(null)
        setPageDetail(null)
        setPagesLoading(false)
        return
      }
      setPagesLoading(true)
      try {
        const nextPages = await listAiMemoryPages(target, {
          workspace: scope.workspace,
          project: scope.project
        })
        if (reqRef.current.pages !== id) {
          return
        }
        setPages(nextPages)
        setSelectedPagePath((prev) =>
          prev && nextPages.some((p) => p.path === prev) ? prev : (nextPages[0]?.path ?? null)
        )
        if (reloadSelectedDetail) {
          setPageReloadTick((tick) => tick + 1)
        }
      } catch (error) {
        if (reqRef.current.pages !== id) {
          return
        }
        setPages([])
        setSelectedPagePath(null)
        setPageDetail(null)
        toast.error(formatErrorMessage(error))
      }
      if (reqRef.current.pages === id) {
        setPagesLoading(false)
      }
    },
    [target, available, invalidateSearch]
  )

  useEffect(() => {
    void loadPagesForScope(selectedScope)
  }, [selectedScope, loadPagesForScope])

  const loadPageDetail = useCallback(
    async (pagePath: string | null) => {
      const id = ++reqRef.current.detail
      if (!selectedScope || !pagePath || !available) {
        setPageDetail(null)
        setPageLoading(false)
        return
      }
      setPageLoading(true)
      try {
        const detail = await readAiMemoryPage(target, {
          workspace: selectedScope.workspace,
          project: selectedScope.project,
          path: pagePath
        })
        if (reqRef.current.detail !== id) {
          return
        }
        setPageDetail(detail)
      } catch (error) {
        if (reqRef.current.detail !== id) {
          return
        }
        setPageDetail(null)
        toast.error(formatErrorMessage(error))
      }
      if (reqRef.current.detail === id) {
        setPageLoading(false)
      }
    },
    [selectedScope, target, available]
  )

  useEffect(() => {
    void loadPageDetail(selectedPagePath)
  }, [selectedPagePath, pageReloadTick, loadPageDetail])

  const handlePageSaved = useCallback(
    (originTargetKey: string, originScope: SelectedMemoryScope, updated: AiMemoryPageDetail) => {
      const cur = selectionRef.current
      if (
        cur.targetKey !== originTargetKey ||
        cur.scopeKey !== scopeKeyOf(originScope) ||
        cur.pagePath !== updated.path
      ) {
        return
      }
      reqRef.current.detail += 1
      setPageLoading(false)
      setPageDetail(updated)
      void loadPagesForScope(originScope)
    },
    [loadPagesForScope]
  )

  const handlePageDeleted = useCallback(
    async (originTargetKey: string, originScope: SelectedMemoryScope, deletedPath: string) => {
      const cur = selectionRef.current
      if (cur.targetKey !== originTargetKey || cur.scopeKey !== scopeKeyOf(originScope)) {
        return
      }
      if (cur.pagePath === deletedPath) {
        setPageDetail(null)
        setSelectedPagePath(null)
      }
      await loadPagesForScope(originScope)
    },
    [loadPagesForScope]
  )

  const runMaintenance = useCallback(
    async (action: AiMemoryMaintenanceAction) => {
      if (!selectedScope) {
        return
      }
      const originTargetKey = targetKey
      const originScope = selectedScope
      setRunningMaintenance(action)
      try {
        const result = await runAiMemoryMaintenance(target, {
          workspace: originScope.workspace,
          project: originScope.project,
          action
        })
        if (result.ok) {
          toast.success(result.message)
          if (
            selectionRef.current.targetKey === originTargetKey &&
            selectionRef.current.scopeKey === scopeKeyOf(originScope)
          ) {
            if (result.output?.trim()) {
              setMaintenanceReport({ action, output: result.output.trim() })
            }
            await loadPagesForScope(originScope, true)
          }
        } else {
          toast.error(result.message)
        }
      } catch (error) {
        toast.error(formatErrorMessage(error))
      }
      setRunningMaintenance(null)
    },
    [selectedScope, loadPagesForScope, target, targetKey]
  )

  return {
    targetKey,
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
    pageLoading,
    searchQuery,
    setSearchQuery,
    searchResults,
    searching,
    runningMaintenance,
    maintenanceReport,
    clearMaintenanceReport: () => setMaintenanceReport(null),
    loadSnapshot,
    loadPagesForScope,
    clearSearch,
    runSearch,
    handlePageSaved,
    handlePageDeleted,
    runMaintenance
  }
}
