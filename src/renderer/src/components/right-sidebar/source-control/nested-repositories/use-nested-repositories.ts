import { useCallback, useEffect, useRef, useState } from 'react'
import type { NestedRepoScanResult } from '../../../../../../shared/project/groups/project-group-types'
import type {
  NestedRepositoryIndexAction,
  NestedRepositoryStatusEntry
} from '../../../../../../shared/git/status/nested-repository-status-types'
import { useNestedRepositoryStatusPolling } from './use-nested-repository-status-polling'
import { translate } from '@/i18n/i18n'
import {
  NESTED_REPOSITORY_SCAN_OPTIONS,
  keepKnownStatuses,
  nestedRepositoryErrorMessage,
  readCachedNestedRepositoryScan,
  repositoriesFromScan,
  writeCachedNestedRepositoryScan,
  type NestedRepository
} from './nested-repository-scan'

export type { NestedRepository } from './nested-repository-scan'

type NestedRepositoryScanState = {
  status: 'idle' | 'scanning' | 'ready' | 'error'
  scan: NestedRepoScanResult | null
  repositories: NestedRepository[]
  error: string | null
}

let nextScanId = 0

/**
 * Discover Git repositories nested under one worktree and read their working-tree status.
 * Local only: discovery and status both run in this app's main process.
 */
export function useNestedRepositories({
  rootPath,
  enabled
}: {
  rootPath: string | null
  enabled: boolean
}) {
  const [scanState, setScanState] = useState<NestedRepositoryScanState>({
    status: 'idle',
    scan: null,
    repositories: [],
    error: null
  })
  const [statuses, setStatuses] = useState<Record<string, NestedRepositoryStatusEntry>>({})
  const [statusError, setStatusError] = useState<string | null>(null)
  const [isReadingStatus, setIsReadingStatus] = useState(false)
  const [isRefreshing, setIsRefreshing] = useState(false)
  const repositoriesRef = useRef<NestedRepository[]>([])
  const statusesRef = useRef(statuses)
  statusesRef.current = statuses
  const scanGenerationRef = useRef(0)
  const statusGenerationRef = useRef(0)
  const activeScanIdRef = useRef<string | null>(null)
  const scanInFlightRef = useRef(false)

  const readStatuses = useCallback(
    async (repositories: readonly NestedRepository[]): Promise<void> => {
      if (!enabled || !rootPath || repositories.length === 0) {
        return
      }
      const generation = ++statusGenerationRef.current
      setIsReadingStatus(true)
      try {
        const result = await window.api.git.nestedStatuses({
          rootPath,
          repositoryPaths: repositories.map((repository) => repository.path)
        })
        if (statusGenerationRef.current !== generation) {
          return
        }
        setStatusError(null)
        setStatuses((previous) => {
          const next = { ...previous }
          for (const entry of result.entries) {
            next[entry.repositoryPath] = entry
          }
          return next
        })
      } catch (error) {
        if (statusGenerationRef.current === generation) {
          setStatusError(nestedRepositoryErrorMessage(error))
        }
      } finally {
        if (statusGenerationRef.current === generation) {
          setIsReadingStatus(false)
        }
      }
    },
    [enabled, rootPath]
  )

  const applyScan = useCallback(
    (scan: NestedRepoScanResult): NestedRepository[] => {
      if (!rootPath) {
        return []
      }
      const repositories = repositoriesFromScan(rootPath, scan)
      repositoriesRef.current = repositories
      setStatuses((previous) => keepKnownStatuses(previous, repositories))
      return repositories
    },
    [rootPath]
  )

  const runScan = useCallback(
    async (force: boolean): Promise<void> => {
      if (!enabled || !rootPath || scanInFlightRef.current) {
        return
      }
      if (!force) {
        const cachedScan = readCachedNestedRepositoryScan(rootPath)
        if (cachedScan) {
          const repositories = applyScan(cachedScan)
          setScanState({
            status: 'ready',
            scan: cachedScan,
            repositories,
            error: null
          })
          void readStatuses(repositories)
          return
        }
      }
      const generation = ++scanGenerationRef.current
      const scanId = `nested-repositories-${Date.now()}-${++nextScanId}`
      activeScanIdRef.current = scanId
      scanInFlightRef.current = true
      setIsRefreshing(true)
      setScanState((previous) => ({
        ...previous,
        status: previous.repositories.length > 0 ? previous.status : 'scanning',
        error: null
      }))
      try {
        const scan = await window.api.projectGroups.scanNested({
          path: rootPath,
          scanId,
          options: NESTED_REPOSITORY_SCAN_OPTIONS
        })
        if (scanGenerationRef.current !== generation) {
          return
        }
        // Retire the progress stream before status reads: late progress must not undo the final scan.
        activeScanIdRef.current = null
        // A timed-out empty walk must not pin "no nested repositories" for the whole cache TTL.
        if (scan.repos.length > 0 || (!scan.timedOut && !scan.stopped)) {
          writeCachedNestedRepositoryScan(rootPath, scan)
        }
        const repositories = applyScan(scan)
        setScanState({ status: 'ready', scan, repositories, error: null })
        await readStatuses(repositories)
      } catch (error) {
        if (scanGenerationRef.current === generation) {
          setScanState((previous) => ({
            ...previous,
            status: 'error',
            error: nestedRepositoryErrorMessage(error)
          }))
        }
      } finally {
        if (scanGenerationRef.current === generation) {
          scanInFlightRef.current = false
          activeScanIdRef.current = null
          setIsRefreshing(false)
        }
      }
    },
    [applyScan, enabled, readStatuses, rootPath]
  )

  const cancelActiveScan = useCallback((): void => {
    const scanId = activeScanIdRef.current
    activeScanIdRef.current = null
    if (scanId) {
      void window.api.projectGroups.cancelNestedScan({ scanId }).catch(() => {})
    }
  }, [])

  /** A worktree switch retires in-flight reads; their results must not land on the next scan. */
  const retireActiveReads = useCallback((): void => {
    scanGenerationRef.current++
    statusGenerationRef.current++
    scanInFlightRef.current = false
    cancelActiveScan()
  }, [cancelActiveScan])

  useEffect(() => {
    if (!enabled || !rootPath) {
      return
    }
    const unsubscribe = window.api.projectGroups.onNestedScanProgress(({ scanId, scan }) => {
      // Late progress from a cancelled or finished scan must not replace its final result.
      if (scanId !== activeScanIdRef.current || scanInFlightRef.current !== true) {
        return
      }
      const repositories = applyScan(scan)
      setScanState({ status: 'scanning', scan, repositories, error: null })
    })
    return unsubscribe
  }, [applyScan, enabled, rootPath])

  useEffect(() => {
    retireActiveReads()
    repositoriesRef.current = []
    setStatuses({})
    setStatusError(null)
    setIsReadingStatus(false)
    setScanState({ status: 'idle', scan: null, repositories: [], error: null })
    setIsRefreshing(false)
    if (enabled && rootPath) {
      void runScan(false)
    }
    return retireActiveReads
    // runScan is rebuilt by rootPath/enabled; the effect must only re-run when they change.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [enabled, retireActiveReads, rootPath])

  useNestedRepositoryStatusPolling({
    enabled,
    repositoriesRef,
    statusesRef,
    readStatuses
  })

  const refresh = useCallback(() => {
    void runScan(true)
  }, [runScan])

  const refreshRepository = useCallback(
    async (repositoryPath: string): Promise<void> => {
      const repository = repositoriesRef.current.find((entry) => entry.path === repositoryPath)
      if (repository) {
        await readStatuses([repository])
      }
    },
    [readStatuses]
  )

  const indexPaths = useCallback(
    async (
      repositoryPath: string,
      filePaths: readonly string[],
      action: NestedRepositoryIndexAction
    ): Promise<void> => {
      if (!enabled || !rootPath || filePaths.length === 0) {
        return
      }
      await window.api.git.nestedIndex({
        rootPath,
        repositoryPath,
        filePaths: [...filePaths],
        action
      })
      await refreshRepository(repositoryPath)
    },
    [enabled, refreshRepository, rootPath]
  )

  const commit = useCallback(
    async (
      repositoryPath: string,
      message: string
    ): Promise<{ success: boolean; error?: string }> => {
      if (!enabled || !rootPath) {
        return {
          success: false,
          error: translate(
            'auto.components.right.sidebar.SourceControl.nestedRepositoryCommitUnavailable',
            'Nested repository commits are unavailable here.'
          )
        }
      }
      const result = await window.api.git.nestedCommit({ rootPath, repositoryPath, message })
      await refreshRepository(repositoryPath)
      return result
    },
    [enabled, refreshRepository, rootPath]
  )

  return {
    status: scanState.status,
    scan: scanState.scan,
    repositories: scanState.repositories,
    statuses,
    error: scanState.error,
    statusError,
    isReadingStatus,
    isRefreshing,
    refresh,
    indexPaths,
    commit
  }
}
