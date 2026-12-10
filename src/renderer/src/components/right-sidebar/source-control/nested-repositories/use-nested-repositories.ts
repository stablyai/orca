import { useCallback, useEffect, useRef, useState } from 'react'
import { runWithFinally } from '@/lib/run-with-finally'
import type { NestedRepoScanResult } from '../../../../../../shared/project/groups/project-group-types'
import type { NestedRepositoryStatusEntry } from '../../../../../../shared/git/status/nested-repository-status-types'
import { useNestedRepositoryMutations } from './use-nested-repository-mutations'
import { useNestedRepositoryStatusPolling } from './use-nested-repository-status-polling'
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

// Keep the counter increment out of components so the React Compiler can lower them.
function takeNextScanId(): number {
  nextScanId += 1
  return nextScanId
}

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
  useEffect(() => {
    statusesRef.current = statuses
  }, [statuses])
  const scanGenerationRef = useRef(0)
  const statusGenerationRef = useRef(0)
  const activeScanIdRef = useRef<string | null>(null)
  const scanInFlightRef = useRef(false)

  const readStatuses = useCallback(
    async (
      repositories: readonly NestedRepository[],
      options?: { reuseLineStats?: boolean }
    ): Promise<void> => {
      if (!enabled || !rootPath || repositories.length === 0) {
        return
      }
      const generation = ++statusGenerationRef.current
      setIsReadingStatus(true)
      await runWithFinally(
        async () => {
          try {
            const result = await window.api.git.nestedStatuses({
              rootPath,
              repositoryPaths: repositories.map((repository) => repository.path),
              ...(options?.reuseLineStats === true ? { reuseLineStats: true } : {})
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
          }
        },
        () => {
          if (statusGenerationRef.current === generation) {
            setIsReadingStatus(false)
          }
        }
      )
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
      const scanId = `nested-repositories-${Date.now()}-${takeNextScanId()}`
      activeScanIdRef.current = scanId
      scanInFlightRef.current = true
      setIsRefreshing(true)
      setScanState((previous) => ({
        ...previous,
        status: previous.repositories.length > 0 ? previous.status : 'scanning',
        error: null
      }))
      await runWithFinally(
        async () => {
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
          }
        },
        () => {
          if (scanGenerationRef.current === generation) {
            scanInFlightRef.current = false
            activeScanIdRef.current = null
            setIsRefreshing(false)
          }
        }
      )
    },
    [applyScan, enabled, readStatuses, rootPath]
  )

  // The mount effect must not re-run on every runScan rebuild, so it reads the latest through a ref.
  const runScanRef = useRef(runScan)
  useEffect(() => {
    runScanRef.current = runScan
  }, [runScan])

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
      void runScanRef.current(false)
    }
    return retireActiveReads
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

  const {
    indexPaths,
    commit,
    resolveConflict,
    push,
    generateCommitMessage,
    cancelGenerateCommitMessage
  } = useNestedRepositoryMutations({
    enabled,
    rootPath,
    refreshRepository
  })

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
    commit,
    resolveConflict,
    push,
    generateCommitMessage,
    cancelGenerateCommitMessage
  }
}
