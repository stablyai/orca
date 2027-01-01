import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useShallow } from '@/store/shallow'
import { useAppStore } from '@/store/index'
import { subscribeAppStoreKeys, useAppStoreFields } from '@/store/use-app-store-keys'
import { workspaceOwnerKeys } from '@/lib/workspace/ownership/worktree-runtime-owner-state'
import {
  getExecutionHostLabel,
  LOCAL_EXECUTION_HOST_ID,
  toRuntimeExecutionHostId
} from '#shared/execution-host/execution-host'
import {
  EXECUTION_HOST_LABEL_FIELDS,
  selectExecutionHostDisplayLabel
} from '@/runtime/hosts/display/execution-host-display-label'
import { getFileExplorerOperationOwnerFromState } from '@/lib/files/explorer/file-explorer-operation-owner'
import {
  getHostBrowseSource,
  hasDesktopHostBrowseApi,
  hostBrowseFilter,
  type HostBrowseSource
} from './file-explorer-host-mode'
import {
  useFileExplorerHostBrowser,
  type FileExplorerHostBrowser
} from './use-file-explorer-host-browser'

export type FileExplorerHostMode = {
  active: boolean
  hostLabel: string
  filterQuery: string
  setFilterQuery: (query: string) => void
  enter: () => void
  exit: () => void
  /** False when this workspace's host cannot be browsed from this client. */
  available: boolean
  browser: FileExplorerHostBrowser
}

type HostVisit = { worktreeId: string; hostKey: string; entry: number }

function getHostKey(source: HostBrowseSource | null): string | null {
  return source?.kind === 'runtime' ? `runtime:${source.environmentId}` : (source?.kind ?? null)
}

/** Host mode is a session-only visit to one workspace; leaving the workspace ends it. */
export function useFileExplorerHostMode({
  activeWorktreeId,
  worktreePath,
  showDotfiles
}: {
  activeWorktreeId: string | null
  worktreePath: string | null
  showDotfiles: boolean
}): FileExplorerHostMode {
  const [visit, setVisit] = useState<HostVisit | null>(null)
  const [filterQuery, setFilterQuery] = useState('')
  const entryCounterRef = useRef(0)
  const owner = useAppStoreFields(
    workspaceOwnerKeys,
    useShallow((s) => getFileExplorerOperationOwnerFromState(s, activeWorktreeId))
  )
  const source = useMemo(() => getHostBrowseSource(owner, hasDesktopHostBrowseApi()), [owner])
  const hostKey = getHostKey(source)
  // Ended during render, not in an effect, so a listing from another workspace or machine never paints.
  if (visit && (visit.worktreeId !== activeWorktreeId || visit.hostKey !== hostKey)) {
    setVisit(null)
    setFilterQuery('')
  }
  const active = visit !== null

  const hostLabel = useAppStoreFields(EXECUTION_HOST_LABEL_FIELDS, (s) =>
    source?.kind === 'runtime'
      ? selectExecutionHostDisplayLabel(s, toRuntimeExecutionHostId(source.environmentId))
      : getExecutionHostLabel(LOCAL_EXECUTION_HOST_ID)
  )

  const filter = useMemo(
    () => hostBrowseFilter(filterQuery, showDotfiles),
    [filterQuery, showDotfiles]
  )
  const browser = useFileExplorerHostBrowser({
    visitKey: active ? `${visit.entry}` : null,
    source,
    worktreeId: activeWorktreeId,
    worktreePath,
    filter
  })
  // A filter belongs to the folder it was typed in; refreshing the same folder keeps it.
  const listedPath = browser.listing?.resolvedPath ?? null
  const [filteredPath, setFilteredPath] = useState(listedPath)
  if (filteredPath !== listedPath) {
    setFilteredPath(listedPath)
    if (filteredPath !== null) {
      setFilterQuery('')
    }
  }

  const enter = useCallback(() => {
    if (hostKey && activeWorktreeId) {
      setVisit({ worktreeId: activeWorktreeId, hostKey, entry: ++entryCounterRef.current })
    }
  }, [activeWorktreeId, hostKey])
  const exit = useCallback(() => {
    setVisit(null)
    setFilterQuery('')
  }, [])

  // A workspace search or Reveal in Explorer must be visible, not run behind the Host overlay.
  useEffect(() => {
    if (!active || !activeWorktreeId) {
      return
    }
    let prev = useAppStore.getState()
    return subscribeAppStoreKeys(['fileSearchStateByWorktree', 'pendingExplorerReveal'], () => {
      const state = useAppStore.getState()
      const next = state.fileSearchStateByWorktree[activeWorktreeId]
      const before = prev.fileSearchStateByWorktree[activeWorktreeId]
      const reveal = state.pendingExplorerReveal
      const previousReveal = prev.pendingExplorerReveal
      prev = state
      if (
        next?.seedRequestId !== before?.seedRequestId ||
        next?.focusRequestId !== before?.focusRequestId ||
        (reveal !== previousReveal && reveal?.worktreeId === activeWorktreeId)
      ) {
        exit()
      }
    })
  }, [active, activeWorktreeId, exit])

  const available = source !== null
  return useMemo(
    () => ({ active, available, hostLabel, filterQuery, setFilterQuery, enter, exit, browser }),
    [active, available, hostLabel, filterQuery, enter, exit, browser]
  )
}
