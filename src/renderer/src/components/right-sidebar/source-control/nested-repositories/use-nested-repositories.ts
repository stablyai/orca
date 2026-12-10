import { useCallback, useEffect, useRef, useState } from 'react'
import { runWithFinally } from '@/lib/run-with-finally'
import type { NestedRepoScanResult } from '../../../../../../shared/project/groups/project-group-types'
import type { NestedRepositoryStatusEntry } from '../../../../../../shared/git/status/nested-repository-status-types'
import { createNestedRepositoryStatusReader } from './nested-repository-status-reader'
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
  // One IPC resolves its entries in one microtask, so flush them into a single render.
  const pendingStatusEntriesRef = useRef<NestedRepositoryStatusEntry[]>([])
  const statusFlushScheduledRef = useRef(false)
  const statusFlushGenerationRef = useRef(0)

  const applyStatusEntry = useCallback((entry: NestedRepositoryStatusEntry): void => {
    pendingStatusEntriesRef.current.push(entry)
    if (statusFlushScheduledRef.current) {
      return
    }
    statusFlushScheduledRef.current = true
    const generation = statusFlushGenerationRef.current
    queueMicrotask(() => {
      if (statusFlushGenerationRef.current !== generation) {
        return
      }
      statusFlushScheduledRef.current = false
      const entries = pendingStatusEntriesRef.current
      pendingStatusEntriesRef.current = []
      if (entries.length === 0) {
        return
      }
      setStatuses((previous) => {
        const next = { ...previous }
        for (const entry of entries) {
          next[entry.repositoryPath] = entry
        }
        return next
      })
    })
  }, [])
  const scanGenerationRef = useRef(0)
  const readerRef = useRef<ReturnType<typeof createNestedRepositoryStatusReader> | null>(null)
  const activeScanIdRef = useRef<string | null>(null)
  const scanInFlightRef = useRef(false)

  const readStatuses = useCallback(
    async (
      repositories: readonly NestedRepository[],
      options?: { reuseLineStats?: boolean }
    ): Promise<void> => {
      await readerRef.current?.read(
        repositories.map(({ path }) => path),
        options?.reuseLineStats
      )
    },
    []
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
    async (force: boolean, knownRepositoryPaths?: ReadonlySet<string>): Promise<void> => {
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
          void readStatuses(repositories, { reuseLineStats: true })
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
            // A refresh already reread the repositories it knew about; only newly discovered ones need a read.
            const toRead = knownRepositoryPaths
              ? repositories.filter((repository) => !knownRepositoryPaths.has(repository.path))
              : repositories
            if (toRead.length > 0) {
              await readStatuses(toRead, { reuseLineStats: true })
            }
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
    readerRef.current?.dispose()
    readerRef.current = null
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
    statusFlushGenerationRef.current += 1
    pendingStatusEntriesRef.current = []
    statusFlushScheduledRef.current = false
    repositoriesRef.current = []
    setStatuses({})
    setStatusError(null)
    setIsReadingStatus(false)
    setScanState({ status: 'idle', scan: null, repositories: [], error: null })
    setIsRefreshing(false)
    if (enabled && rootPath) {
      readerRef.current = createNestedRepositoryStatusReader(
        async (paths, reuseLineStats) => {
          const { entries } = await window.api.git.nestedStatuses({
            rootPath,
            repositoryPaths: [...paths],
            reuseLineStats
          })
          return entries
        },
        applyStatusEntry,
        setIsReadingStatus,
        setStatusError
      )
      void runScanRef.current(false)
    }
    return retireActiveReads
  }, [applyStatusEntry, enabled, retireActiveReads, rootPath])

  const canPoll = useCallback(
    () => readerRef.current?.busy === false && !scanInFlightRef.current,
    []
  )
  useNestedRepositoryStatusPolling({
    enabled,
    canPoll,
    repositoriesRef,
    statusesRef,
    readStatuses
  })

  // Reread known repositories immediately and rescan behind it; rewalking the tree is the slow part.
  const refresh = useCallback(() => {
    const current = repositoriesRef.current
    if (current.length > 0) {
      void readStatuses(current, { reuseLineStats: true })
    }
    void runScan(
      true,
      current.length > 0 ? new Set(current.map((repository) => repository.path)) : undefined
    )
  }, [readStatuses, runScan])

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
