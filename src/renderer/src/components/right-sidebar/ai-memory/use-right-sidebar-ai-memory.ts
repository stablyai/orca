import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { toast } from 'sonner'
import type {
  AiMemoryBootstrapSnapshot,
  AiMemoryPageDetail,
  AiMemoryPageSummary,
  AiMemorySearchResult
} from '../../../../../shared/ai-memory/ai-memory-types'
import {
  getAiMemoryBootstrapSnapshot,
  isAiMemoryUnsupportedOnHostError,
  listAiMemoryPages,
  readAiMemoryPage,
  searchAiMemory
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
  const [unsupportedHost, setUnsupportedHost] = useState(false)
  const [selectedKey, setSelectedKey] = useState<string | null>(null)
  const [pages, setPages] = useState<AiMemoryPageSummary[]>([])
  const [loadingPages, setLoadingPages] = useState(false)
  const [selectedPagePath, setSelectedPagePath] = useState<string | null>(null)
  const [pageDetail, setPageDetail] = useState<AiMemoryPageDetail | null>(null)
  const [loadingPage, setLoadingPage] = useState(false)
  const [searchQuery, setSearchQuery] = useState('')
  const [searchResults, setSearchResults] = useState<AiMemorySearchResult[] | null>(null)
  const [searching, setSearching] = useState(false)

  const loadSnapshot = useCallback(async () => {
    if (!target) {
      setSnapshot(null)
      return
    }
    setLoadingSnapshot(true)
    setUnsupportedHost(false)
    try {
      const next = await getAiMemoryBootstrapSnapshot(target)
      setSnapshot(next)
    } catch (error) {
      if (isAiMemoryUnsupportedOnHostError(error)) {
        setUnsupportedHost(true)
      } else {
        toast.error(error instanceof Error ? error.message : String(error))
      }
      setSnapshot(null)
    }
    setLoadingSnapshot(false)
  }, [target])

  useEffect(() => {
    setSelectedKey(null)
    setSelectedPagePath(null)
    setPageDetail(null)
    setSearchQuery('')
    setSearchResults(null)
    void loadSnapshot()
  }, [targetKey, loadSnapshot])

  const projectOptions = useMemo<RightSidebarMemoryProjectOption[]>(
    () => buildRightSidebarProjectOptions(snapshot, workspaceRepoScope),
    [snapshot, workspaceRepoScope]
  )

  const lastWorkspaceSwitchKeyRef = useRef<string | null>(null)
  const workspaceSwitchKey = `${activeWorktreeId ?? ''}::${activeWorkspaceKey ?? ''}`

  useEffect(() => {
    const workspaceChanged = lastWorkspaceSwitchKeyRef.current !== workspaceSwitchKey
    if (workspaceChanged) {
      lastWorkspaceSwitchKeyRef.current = workspaceSwitchKey
      setSelectedPagePath(null)
      setPageDetail(null)
      setSearchQuery('')
      setSearchResults(null)
    }

    if (projectOptions.length === 0) {
      setSelectedKey(null)
      return
    }
    const workspaceDefault = projectOptions.find((item) => item.inActiveWorkspace)
    setSelectedKey((prev) => {
      if (!workspaceChanged && prev && projectOptions.some((item) => item.key === prev)) {
        return prev
      }
      return (workspaceDefault ?? projectOptions[0]).key
    })
  }, [projectOptions, workspaceSwitchKey])

  const activeProject = useMemo(
    () => projectOptions.find((item) => item.key === selectedKey) ?? null,
    [projectOptions, selectedKey]
  )

  const loadPages = useCallback(
    async (project: RightSidebarMemoryProjectOption) => {
      if (!target) {
        return
      }
      setLoadingPages(true)
      try {
        const next = await listAiMemoryPages(target, {
          workspace: project.workspace,
          project: project.project
        })
        setPages(next)
      } catch (error) {
        toast.error(error instanceof Error ? error.message : String(error))
        setPages([])
      }
      setLoadingPages(false)
    },
    [target]
  )

  useEffect(() => {
    if (!activeProject) {
      setPages([])
      setSelectedPagePath(null)
      setPageDetail(null)
      return
    }
    setSelectedPagePath(null)
    setPageDetail(null)
    setSearchResults(null)
    void loadPages(activeProject)
  }, [activeProject, loadPages])

  const openPage = useCallback(
    async (pagePath: string) => {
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
        setPageDetail(detail)
      } catch (error) {
        toast.error(error instanceof Error ? error.message : String(error))
        setPageDetail(null)
      }
      setLoadingPage(false)
    },
    [activeProject, target]
  )

  const closePage = useCallback(() => {
    setSelectedPagePath(null)
    setPageDetail(null)
  }, [])

  const runSearch = useCallback(
    async (query: string) => {
      setSearchQuery(query)
      const trimmed = query.trim()
      if (!trimmed || !target || !activeProject) {
        setSearchResults(null)
        return
      }
      setSearching(true)
      try {
        const results = await searchAiMemory(target, {
          workspace: activeProject.workspace,
          project: activeProject.project,
          query: trimmed,
          limit: 20
        })
        setSearchResults(results)
      } catch (error) {
        toast.error(error instanceof Error ? error.message : String(error))
      }
      setSearching(false)
    },
    [activeProject, target]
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
    snapshot,
    loadingSnapshot,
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
    setPageDetail,
    loadingPage,
    searchQuery,
    searchResults,
    searching,
    openPage,
    closePage,
    runSearch,
    loadPages,
    handleRefresh
  }
}
