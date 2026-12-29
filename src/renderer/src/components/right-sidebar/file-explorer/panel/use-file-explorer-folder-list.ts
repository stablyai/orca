import { useEffect, useRef, useState } from 'react'
import { normalizeRuntimePathForComparison } from '#shared/file-access/cross-platform-path'
import { subscribeFileExplorerWatch } from '../watching/file-explorer-watch-transport'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { runtimeHostConnectionStateForEntry } from '@/runtime/hosts/connections/runtime-host-connection-state'
import { useRuntimeHostStatusSelector } from '@/store/slices/runtime-status/views/use-runtime-status-view'
import { readRuntimeDirectoryPage } from '@/runtime/files/reads/runtime-directory-page-client'
import { getRuntimeGitIgnoredPaths } from '@/runtime/source-control/git/runtime-git-status-client'
import {
  FILE_READ_DIR_MAX_PAGE_ENTRIES,
  type DirEntryCursor
} from '#shared/file-listing/file-dir-page'
import { buildIgnoredSet, isPathIgnored } from '#shared/git/status/git-path-decoration'
import {
  captureFileExplorerOperationGuard,
  getFileExplorerOperationRoute,
  useFileListOperationOwner
} from '@/lib/files/explorer/file-explorer-operation-owner'
import { listFileExplorerFolders, readListedFolderEntries } from './file-explorer-folder-list'
import { describeFileExplorerReadError } from './file-explorer-read-error'

type FolderListing = {
  paths: string[]
  loading: boolean
  truncated: boolean
  error: string | null
}

const EMPTY_PATHS: string[] = []
const EMPTY_LISTING: FolderListing = {
  paths: EMPTY_PATHS,
  loading: false,
  truncated: false,
  error: null
}
const LOADING_LISTING: FolderListing = { ...EMPTY_LISTING, loading: true }
const IGNORE_BATCH = 256
/** Rest between walk cycles while files keep changing. */
export const FOLDER_WALK_COOLDOWN_MS = 5000

export function useFileExplorerFolderList({
  enabled,
  worktreeId,
  worktreePath,
  rootPath,
  showDotfiles,
  hideGitIgnored,
  rescanToken = 0
}: {
  enabled: boolean
  worktreeId: string | null
  worktreePath: string | null
  rootPath: string | null
  showDotfiles: boolean
  hideGitIgnored: boolean
  /** A new value walks again, e.g. after a manual tree refresh during an open search. */
  rescanToken?: number
}): FolderListing {
  const operationOwner = useFileListOperationOwner(worktreeId)
  const ownerKey = JSON.stringify(operationOwner)
  const connectionId = getFileExplorerOperationRoute(operationOwner)?.connectionId
  const connectionStatus = useAppStoreKey('sshConnectionStates', (states) =>
    connectionId ? states.get(connectionId)?.status : undefined
  )
  const runtimeConnected = useRuntimeHostStatusSelector(
    operationOwner.kind === 'runtime' ? operationOwner.environmentId : null,
    (entry) => runtimeHostConnectionStateForEntry(entry) === 'connected'
  )
  const [reconnects, setReconnects] = useState(0)
  const requestWalkRef = useRef<(() => void) | null>(null)
  const environmentId = operationOwner.kind === 'runtime' ? operationOwner.environmentId : null
  const resolved = operationOwner.kind !== 'unresolved'
  useEffect(() => {
    if (!enabled || !resolved || !worktreePath || !rootPath) {
      return
    }
    const watchedPath = normalizeRuntimePathForComparison(worktreePath)
    let timer: number | undefined
    const unsubscribe = subscribeFileExplorerWatch(
      environmentId,
      connectionId ?? null,
      (payload) => {
        if (normalizeRuntimePathForComparison(payload.worktreePath) !== watchedPath) {
          return
        }
        // Some watchers omit the directory flag for removed paths.
        if (
          !payload.events.some(
            ({ kind, isDirectory }) =>
              kind === 'overflow' || (kind !== 'update' && isDirectory !== false)
          )
        ) {
          return
        }
        window.clearTimeout(timer)
        timer = window.setTimeout(() => requestWalkRef.current?.(), 500)
      }
    )
    return () => {
      window.clearTimeout(timer)
      unsubscribe()
    }
  }, [enabled, resolved, worktreePath, rootPath, environmentId, connectionId])
  const key = [
    worktreeId,
    worktreePath,
    rootPath,
    ownerKey,
    connectionStatus ?? '',
    reconnects,
    rescanToken,
    showDotfiles,
    hideGitIgnored
  ].join('\n')
  const [result, setResult] = useState<(FolderListing & { key: string }) | null>(null)
  const settledKeyRef = useRef<string | null>(null)
  const wasRuntimeConnectedRef = useRef(runtimeConnected)
  const walkIncomplete = result?.key !== key || result.truncated

  // Why: runtime owners have no connection ID, so an incomplete walk retries when the host is back.
  // A complete walk stays, so status checks do not repeat it.
  useEffect(() => {
    const cameBack = runtimeConnected && !wasRuntimeConnectedRef.current
    wasRuntimeConnectedRef.current = runtimeConnected
    if (cameBack && enabled && walkIncomplete) {
      setReconnects((count) => count + 1)
    }
  }, [enabled, runtimeConnected, walkIncomplete])

  useEffect(() => {
    if (!enabled || !worktreeId || !worktreePath || !rootPath) {
      // Why: a new search session walks again, so deleted or new folders show up. Dropping the old
      // result also makes the next session read as pending until its own walk settles.
      settledKeyRef.current = null
      setResult(null)
      return
    }
    const settled = settledKeyRef.current === key
    if (!settled) {
      // Why: the stored result is replaced below, so an older settled key no longer matches it.
      // Dropping the result too keeps A -> B -> A from showing A's old walk as settled while the
      // new A walk still runs.
      settledKeyRef.current = null
      setResult(null)
      if (!getFileExplorerOperationRoute(JSON.parse(ownerKey))) {
        settledKeyRef.current = key
        setResult({ ...EMPTY_LISTING, key })
        return
      }
    }

    const controller = new AbortController()
    const { signal } = controller
    const scan = async (): Promise<{ paths: string[]; truncated: boolean }> => {
      const guard = captureFileExplorerOperationGuard(worktreeId, JSON.parse(ownerKey))
      const context = {
        target: guard.route.target,
        connectionId: guard.route.connectionId,
        worktreeId,
        worktreePath
      }
      return listFileExplorerFolders({
        worktreePath,
        rootPath,
        showDotfiles,
        signal,
        async readDirectory(path, budget) {
          return readListedFolderEntries(
            async (after: DirEntryCursor | undefined) => {
              signal.throwIfAborted()
              guard.assertCurrent()
              return readRuntimeDirectoryPage(
                context,
                path,
                { ...(after ? { after } : {}), limit: FILE_READ_DIR_MAX_PAGE_ENTRIES },
                { followSymlinks: false, wakeWslDistro: false }
              )
            },
            signal,
            budget
          )
        },
        filterIgnored: hideGitIgnored
          ? async (paths) => {
              const included: string[] = []
              for (let offset = 0; offset < paths.length; offset += IGNORE_BATCH) {
                signal.throwIfAborted()
                guard.assertCurrent()
                const batch = paths.slice(offset, offset + IGNORE_BATCH)
                const ignored = buildIgnoredSet(
                  await getRuntimeGitIgnoredPaths(context, batch),
                  worktreePath
                )
                included.push(...batch.filter((path) => !isPathIgnored(ignored, path)))
              }
              return included
            }
          : undefined
      })
    }

    let walking = false
    let changedWhileWalking = false
    let cooldownTimer: number | undefined
    const walk = async (): Promise<void> => {
      // Why: restarting on each change could keep a large walk from ever finishing under a busy build.
      if (walking) {
        changedWhileWalking = true
        return
      }
      // The walk at the end of the cooldown also covers this change.
      if (cooldownTimer !== undefined) {
        return
      }
      walking = true
      // One walk, then at most one follow-up for changes that arrived during it.
      for (let remaining = 2; remaining > 0; remaining -= 1) {
        changedWhileWalking = false
        try {
          const listing = await scan()
          if (signal.aborted) {
            return
          }
          settledKeyRef.current = key
          setResult({ ...listing, key, loading: false, error: null })
        } catch (error) {
          if (signal.aborted) {
            return
          }
          // Why: callers still show cached folders, so the failed walk marks that fallback incomplete.
          settledKeyRef.current = null
          setResult({
            ...EMPTY_LISTING,
            key,
            truncated: true,
            error: describeFileExplorerReadError(error)
          })
        }
        if (!changedWhileWalking) {
          break
        }
      }
      walking = false
      // Why: changes during the follow-up must still show up, but must not chain walks back to back.
      if (changedWhileWalking) {
        cooldownTimer = window.setTimeout(() => {
          cooldownTimer = undefined
          void walk()
        }, FOLDER_WALK_COOLDOWN_MS)
      }
    }
    // The last listing stays up while a watch event's walk runs.
    const requestWalk = (): void => void walk()
    requestWalkRef.current = requestWalk
    if (!settled) {
      requestWalk()
    }
    return () => {
      window.clearTimeout(cooldownTimer)
      controller.abort()
      if (requestWalkRef.current === requestWalk) {
        requestWalkRef.current = null
      }
    }
  }, [enabled, hideGitIgnored, key, ownerKey, rootPath, showDotfiles, worktreeId, worktreePath])

  if (!enabled || !worktreeId || !worktreePath || !rootPath) {
    return EMPTY_LISTING
  }
  return result?.key === key ? result : LOADING_LISTING
}
