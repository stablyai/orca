import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { toast } from 'sonner'
import type {
  AiMemoryBootstrapSnapshot,
  AiMemoryPageDetail,
  AiMemoryPageSummary
} from '../../../../../shared/ai-memory/ai-memory-types'
import {
  formatErrorMessage,
  useAiMemorySearch
} from '@/components/ai-memory/ai-memory-request-guards'
import {
  getAiMemoryBootstrapSnapshot,
  isAiMemoryUnsupportedOnHostError,
  listAiMemoryPages,
  readAiMemoryPage
} from '@/runtime/ai-memory/ai-memory-client'
import { useAppStore } from '@/store'
import { aiMemoryTargetKey, useWorkspaceAiMemoryTarget } from './use-ai-memory-availability'
import {
  buildRightSidebarProjectOptions,
  useWorkspaceMemoryRepoScope,
  type RightSidebarMemoryProjectOption
} from './workspace-memory-scope'

export function useRightSidebarAiMemory() {
  const activeWorktreeId = useAppStore((s) => s.activeWorktreeId)
  const activeWorkspaceKey = useAppStore((s) => s.activeWorkspaceKey)
  const target = useWorkspaceAiMemoryTarget(activeWorktreeId)
  const targetKey = aiMemoryTargetKey(target)
  const workspaceRepoScope = useWorkspaceMemoryRepoScope()

  const [snapshot, setSnapshot] = useState<AiMemoryBootstrapSnapshot | null>(null)
  const [loadingSnapshot, setLoadingSnapshot] = useState(false)
  const [bootstrapError, setBootstrapError] = useState<string | null>(null)
  const [unsupportedHost, setUnsupportedHost] = useState(false)
  const [selectedKey, setSelectedKey] = useState<string | null>(null)
  const [pages, setPages] = useState<AiMemoryPageSummary[]>([])
  const [loadingPages, setLoadingPages] = useState(false)
  const [selectedPagePath, setSelectedPagePath] = useState<string | null>(null)
  const [pageDetail, setPageDetail] = useState<AiMemoryPageDetail | null>(null)
  const [loadingPage, setLoadingPage] = useState(false)

  const reqRef = useRef({ bootstrap: 0, pages: 0, detail: 0 })
  const selectionRef = useRef<{
    targetKey: string | null
    selectedKey: string | null
    pagePath: string | null
  }>({
    targetKey,
    selectedKey: null,
    pagePath: null
  })
  useEffect(() => {
    selectionRef.current = { targetKey, selectedKey, pagePath: selectedPagePath }
  }, [targetKey, selectedKey, selectedPagePath])

  const loadSnapshot = useCallback(async () => {
    const id = ++reqRef.current.bootstrap
    if (!target) {
      setSnapshot(null)
      setBootstrapError(null)
      setLoadingSnapshot(false)
      return
    }
    setLoadingSnapshot(true)
    setUnsupportedHost(false)
    setBootstrapError(null)
    try {
      const next = await getAiMemoryBootstrapSnapshot(target)
      if (reqRef.current.bootstrap !== id) {
        return
      }
      setSnapshot(next)
    } catch (error) {
      if (reqRef.current.bootstrap !== id) {
        return
      }
      if (isAiMemoryUnsupportedOnHostError(error)) {
        setUnsupportedHost(true)
      } else {
        const message = formatErrorMessage(error)
        setBootstrapError(message)
        toast.error(message)
      }
      setSnapshot(null)
    }
    if (reqRef.current.bootstrap === id) {
      setLoadingSnapshot(false)
    }
  }, [target])

  const projectOptions = useMemo<RightSidebarMemoryProjectOption[]>(
    () => buildRightSidebarProjectOptions(snapshot, workspaceRepoScope),
    [snapshot, workspaceRepoScope]
  )

  const activeProject = useMemo(
    () => projectOptions.find((item) => item.key === selectedKey) ?? null,
    [projectOptions, selectedKey]
  )

  const { searchQuery, searchResults, searching, clearSearch, invalidateSearch, runSearch } =
    useAiMemorySearch(target, activeProject, 20)

  useEffect(() => {
    reqRef.current.pages += 1
    reqRef.current.detail += 1
    clearSearch()
    setSnapshot(null)
    setBootstrapError(null)
    setSelectedKey(null)
    setPages([])
    setSelectedPagePath(null)
    setPageDetail(null)
    void loadSnapshot()
  }, [targetKey, loadSnapshot, clearSearch])

  const lastWorkspaceSwitchKeyRef = useRef<string | null>(null)
  const workspaceSwitchKey = `${activeWorktreeId ?? ''}::${activeWorkspaceKey ?? ''}`

  useEffect(() => {
    const workspaceChanged = lastWorkspaceSwitchKeyRef.current !== workspaceSwitchKey
    if (workspaceChanged) {
      lastWorkspaceSwitchKeyRef.current = workspaceSwitchKey
      reqRef.current.detail += 1
      clearSearch()
      setSelectedPagePath(null)
      setPageDetail(null)
    }
    if (projectOptions.length === 0) {
      setSelectedKey(null)
      return
    }
    const workspaceDefault = projectOptions.find((item) => item.inActiveWorkspace)
    setSelectedKey((prev) =>
      !workspaceChanged && prev && projectOptions.some((item) => item.key === prev)
        ? prev
        : (workspaceDefault ?? projectOptions[0]).key
    )
  }, [projectOptions, workspaceSwitchKey, clearSearch])

  const loadPages = useCallback(
    async (project: RightSidebarMemoryProjectOption) => {
      const id = ++reqRef.current.pages
      if (!target) {
        return
      }
      setLoadingPages(true)
      try {
        const next = await listAiMemoryPages(target, {
          workspace: project.workspace,
          project: project.project
        })
        if (reqRef.current.pages !== id) {
          return
        }
        setPages(next)
      } catch (error) {
        if (reqRef.current.pages !== id) {
          return
        }
        toast.error(formatErrorMessage(error))
        setPages([])
      }
      if (reqRef.current.pages === id) {
        setLoadingPages(false)
      }
    },
    [target]
  )

  useEffect(() => {
    reqRef.current.detail += 1
    invalidateSearch()
    setSelectedPagePath(null)
    setPageDetail(null)
    if (!activeProject) {
      setPages([])
      return
    }
    void loadPages(activeProject)
  }, [activeProject, loadPages, invalidateSearch])

  const openPage = useCallback(
    async (pagePath: string) => {
      const id = ++reqRef.current.detail
      if (!target || !activeProject) {
        return
      }
      setSelectedPagePath(pagePath)
      setLoadingPage(true)
      try {
        const detail = await readAiMemoryPage(target, {
          workspace: activeProject.workspace,
          project: activeProject.project,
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
        toast.error(formatErrorMessage(error))
        setPageDetail(null)
      }
      if (reqRef.current.detail === id) {
        setLoadingPage(false)
      }
    },
    [activeProject, target]
  )

  const closePage = useCallback(() => {
    reqRef.current.detail += 1
    setSelectedPagePath(null)
    setPageDetail(null)
    setLoadingPage(false)
  }, [])

  const handlePageSaved = useCallback(
    (
      originTargetKey: string | null,
      originProject: RightSidebarMemoryProjectOption,
      updated: AiMemoryPageDetail
    ) => {
      const cur = selectionRef.current
      if (
        cur.targetKey !== originTargetKey ||
        cur.selectedKey !== originProject.key ||
        cur.pagePath !== updated.path
      ) {
        return
      }
      setPageDetail(updated)
      void loadPages(originProject)
    },
    [loadPages]
  )

  const handlePageDeleted = useCallback(
    async (
      originTargetKey: string | null,
      originProject: RightSidebarMemoryProjectOption,
      deletedPath: string
    ) => {
      const cur = selectionRef.current
      if (cur.targetKey !== originTargetKey || cur.selectedKey !== originProject.key) {
        return
      }
      if (cur.pagePath === deletedPath) {
        closePage()
      }
      await loadPages(originProject)
    },
    [closePage, loadPages]
  )

  const handlePageCreated = useCallback(
    async (
      originTargetKey: string | null,
      originProject: RightSidebarMemoryProjectOption,
      pagePath: string
    ) => {
      const cur = selectionRef.current
      if (cur.targetKey !== originTargetKey || cur.selectedKey !== originProject.key) {
        return
      }
      await loadPages(originProject)
      await openPage(pagePath)
    },
    [loadPages, openPage]
  )

  const handleRefresh = useCallback(async () => {
    await loadSnapshot()
    if (activeProject) {
      await loadPages(activeProject)
      if (selectedPagePath) {
        await openPage(selectedPagePath)
      }
    }
  }, [activeProject, loadPages, loadSnapshot, openPage, selectedPagePath])

  return {
    target,
    targetKey,
    snapshot,
    loadingSnapshot,
    bootstrapError,
    unsupportedHost,
    isMultiRoot: workspaceRepoScope.isMultiRoot,
    projectOptions,
    activeProject,
    selectedKey,
    setSelectedKey,
    pages,
    loadingPages,
    selectedPagePath,
    pageDetail,
    loadingPage,
    searchQuery,
    searchResults,
    searching,
    openPage,
    closePage,
    runSearch,
    handlePageSaved,
    handlePageDeleted,
    handlePageCreated,
    handleRefresh
  }
}
