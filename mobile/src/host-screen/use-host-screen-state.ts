import { useCallback, useRef, useState, type SetStateAction } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import type { ExecutionHostId } from '../../../src/shared/execution-host/execution-host'
import type { ExecutionHostHealth } from '../../../src/shared/execution-host/execution-host-health'
import { storedHostDescriptor, type HostStoredDescriptor } from './identity/host-stored-identity'
import type { RpcClient } from '../transport/rpc/rpc-client-contract'
import type { HostProfile } from '../host-catalog/host-profile'
import {
  INITIAL_MOBILE_VIEW,
  type MobileViewState
} from '../worktree/workspace-list/workspace-view-settings'

import type { ServedProjectSections } from '../../../src/shared/sidebar-list/catalog/project-section-catalog-schema'
import type { SectionRepo, Worktree } from '../worktree/workspace-list/workspace-list-types'
import {
  NO_SERVER_WORKSPACES,
  type ServerWorkspaces
} from '../worktree/execution-hosts/server-workspaces'
import type { ProjectGroup } from '../../../src/shared/project/groups/project-group-types'
import { cachedHostWorktrees } from './catalog/host-list-queries'
import type { HostWorktreeDisplay } from './catalog/host-worktree-display'
import { useHostCatalogDependencies } from './workspace-list/use-host-catalog-dependencies'
import { cachedHostView, useHostViewMemory } from './view-settings/host-view-memory'

const UNANSWERED_DESKTOP_REPOS: { rows: readonly SectionRepo[]; authority?: string } = {
  rows: []
}

export function useHostScreenState(
  hostId: string | undefined,
  storedHost: HostProfile | null = null,
  repoAuthority?: string
) {
  const queryClient = useQueryClient()
  // The rows this world last read for the host, so a reopened list paints them in its first frame.
  const [initialCache] = useState(() => cachedHostWorktrees(queryClient, hostId))
  const [catalogHostId, setCatalogHostId] = useState(hostId)
  const clientRef = useRef<RpcClient | null>(null)
  const [worktreeDisplay, setWorktreeDisplay] = useState<HostWorktreeDisplay>({
    rows: initialCache ?? [],
    source: 'restored'
  })
  const setWorktrees = useCallback((update: SetStateAction<Worktree[]>) => {
    setWorktreeDisplay((current) => {
      const rows = typeof update === 'function' ? update(current.rows) : update
      return current.rows === rows ? current : { ...current, rows }
    })
  }, [])
  // Highlight local navigation immediately instead of waiting for the next poll.
  const [optimisticActiveWorktreeIdentity, setOptimisticActiveWorktreeIdentity] = useState<
    string | null
  >(null)
  const [seedHost] = useState(storedHost)
  const [hostName, setHostName] = useState(seedHost?.name ?? '')
  // The stored name identity, loaded with the name so the header can label an offline host.
  const [hostStoredDescriptor, setHostStoredDescriptor] = useState<HostStoredDescriptor | null>(
    seedHost ? storedHostDescriptor(seedHost) : null
  )
  const [error, setError] = useState('')
  // Keep action errors separate from identity errors so a failed action cannot replace the list and its recovery controls.
  const [actionError, setActionError] = useState('')
  const [lastKnownWorktrees, setLastKnownWorktrees] = useState<Worktree[]>(initialCache ?? [])
  const [search, setSearch] = useState('')
  const [view, setView] = useState<MobileViewState>(
    () => cachedHostView(queryClient, hostId) ?? INITIAL_MOBILE_VIEW
  )
  const viewRef = useRef(view)
  const rememberView = useHostViewMemory(hostId)
  const [servedProjectSections, setServedProjectSections] = useState<ServedProjectSections | null>(
    null
  )
  const [desktopRepoCatalog, setDesktopRepoCatalog] = useState(UNANSWERED_DESKTOP_REPOS)
  const [repoHostIdByRepoId, setRepoHostIdByRepoId] = useState<Map<string, ExecutionHostId>>(
    new Map()
  )
  const [hostLabelById, setHostLabelById] = useState<Map<ExecutionHostId, string>>(new Map())
  const [hostHealthById, setHostHealthById] = useState<Map<ExecutionHostId, ExecutionHostHealth>>(
    new Map()
  )
  const [hostPlatform, setHostPlatform] = useState<NodeJS.Platform | null>(null)
  const [serverWorkspaces, setServerWorkspaces] = useState<ServerWorkspaces>(NO_SERVER_WORKSPACES)
  const [serverNotice, setServerNotice] = useState<string | null>(null)
  const [showWorkspaceOptions, setShowWorkspaceOptions] = useState(false)
  const [actionTarget, setActionTarget] = useState<Worktree | null>(null)
  const [confirmDelete, setConfirmDelete] = useState<Worktree | null>(null)
  const [confirmRemoveHost, setConfirmRemoveHost] = useState(false)
  const [showNewWorktree, setShowNewWorktree] = useState(false)
  const setNewWorktreeVisible = useCallback((visible: boolean) => setShowNewWorktree(visible), [])
  const [sleptIds, setSleptIds] = useState<Set<string>>(new Set())
  const [pinnedIds, setPinnedIds] = useState<Set<string>>(new Set())
  const [showPinnedInGroups, setShowPinnedInGroups] = useState(false)
  const [hostProjectGroups, setHostProjectGroups] = useState<readonly ProjectGroup[]>([])

  if (catalogHostId !== hostId) {
    const rows = cachedHostWorktrees(queryClient, hostId) ?? []
    setCatalogHostId(hostId)
    setWorktreeDisplay({ rows, source: 'restored' })
    setLastKnownWorktrees(rows)
    setDesktopRepoCatalog(UNANSWERED_DESKTOP_REPOS)
    setServerWorkspaces(NO_SERVER_WORKSPACES)
  }

  const answeredDesktopRepos =
    catalogHostId === hostId && repoAuthority && desktopRepoCatalog.authority === repoAuthority
      ? desktopRepoCatalog.rows
      : undefined
  const catalogDependencies = useHostCatalogDependencies(
    hostId,
    repoAuthority,
    worktreeDisplay,
    answeredDesktopRepos
  )

  return {
    actionTarget,
    catalogDependencies,
    clientRef,
    confirmDelete,
    confirmRemoveHost,
    hostProjectGroups,
    actionError,
    error,
    hostLabelById,
    hostHealthById,
    hostName,
    hostPlatform,
    hostStoredDescriptor,
    lastKnownWorktrees,
    optimisticActiveWorktreeIdentity,
    pinnedIds,
    repoHostIdByRepoId,
    servedProjectSections,
    desktopRepos: desktopRepoCatalog.rows,
    answeredDesktopRepos,
    search,
    serverNotice,
    serverWorkspaces,
    setActionTarget,
    setConfirmDelete,
    setConfirmRemoveHost,
    setHostProjectGroups,
    setActionError,
    setError,
    setHostLabelById,
    setHostHealthById,
    setHostName,
    setHostPlatform,
    setHostStoredDescriptor,
    setLastKnownWorktrees,
    setOptimisticActiveWorktreeIdentity,
    setPinnedIds,
    setRepoHostIdByRepoId,
    setServedProjectSections,
    setDesktopRepoCatalog,
    setNewWorktreeVisible,
    setSearch,
    setServerNotice,
    setServerWorkspaces,
    setShowWorkspaceOptions,
    setShowPinnedInGroups,
    setSleptIds,
    setWorktrees,
    setWorktreeDisplay,
    showNewWorktree,
    showWorkspaceOptions,
    showPinnedInGroups,
    setView,
    rememberView,
    view,
    viewRef,
    sleptIds,
    worktrees: worktreeDisplay.rows,
    worktreeDisplay
  }
}

export type HostScreenState = ReturnType<typeof useHostScreenState>
