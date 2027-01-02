import { useCallback, useRef } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { ORCA_SIDEBAR_INPUTS_IS_MAIN } from '#shared/sidebar-list/feed/sidebar-inputs-switch'
import type { useRouter } from 'expo-router'
import { BRIDGE_OPEN_INTENT_ROUTE_PARAM } from '../../mobile-web-shell/bridge/page-lifecycle/bridge-route-update'
import { floatingWorkspaceSessionPath } from '../../session/floating-workspace'
import { holdSessionLeave } from '../../session/session-leave-guard'
import { savePinnedIds } from '../../storage/preferences'
import type { useForgetHostClient } from '../../transport/connection/host-client-hooks'
import { removeHostAndCloseClient } from '../../host-catalog/host-removal-lifecycle'
import { isPageHostRemovalUnavailable } from '../../host-catalog/page-host-removal-refusal'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import {
  rpcClientForExecutionHost,
  workspaceRouteExecutionHost
} from '../../worktree/execution-hosts/execution-host-scoped-rpc-client'
import { serverUpdateNeededNotice } from '../../host-route-notice'
import type { ConnectionState } from '../../transport/connection/connection-state'
import { leaveHostRoute } from '../../host-route-exit'
import {
  getWorktreeRowIdentity,
  isSameWorktreeRow
} from '../../worktree/row-presentation/worktree-host-row-identity'
import { noteLastVisitedWorktree } from '../../worktree/navigation/last-visited-worktree-by-host'
import { isWorktreePinned } from '../../worktree/workspace-list/workspace-list-sections'
import type { Worktree } from '../../worktree/workspace-list/workspace-list-types'
import { worktreeSleep } from '../host-screen-operations'
import { activateTappedWorktree } from '../worktree-activation'
import { useNativeLauncher } from '../../new-workspace/use-native-launcher'
import type { HostScreenState } from '../use-host-screen-state'
import { removeHostErrorMessage, useHostWorktreeDelete } from './use-host-worktree-delete'
import { useHostWorktreeRowWrites, type OnRowPatched } from './use-host-worktree-row-writes'
import { useHostProjectRemoval } from './use-host-project-removal'
import { useHostMutation, type HostMutationPhase } from '../../query/host-mutation'
import { workspaceRename } from './workspace-rename-mutation'

type OpenTarget = Pick<Worktree, 'worktreeId' | 'hostId' | 'displayName' | 'repo'>

// The host answers before the sleep runs and reports no failure here. Its terminals get 12 s; after
// that the row shows what the host reports, even while a slow chat is still stopping.
const SLEPT_ROW_MAX_MS = 15_000

export function useHostWorktreeActions(args: {
  client: RpcClient | null
  connState: ConnectionState
  embedded: boolean
  fetchWorktrees: (options?: { allowDuringModal?: boolean; serverRows?: boolean }) => Promise<void>
  forgetHostClient: ReturnType<typeof useForgetHostClient>
  hostCapabilities: readonly string[]
  /** The desktop's status has been read; before that its capabilities are unknown, not missing. */
  hostStatusKnown: boolean
  hostId: string | undefined
  leaveHostList: () => void
  listElsewhere: boolean
  onRowPatched?: OnRowPatched
  pathname: string
  router: ReturnType<typeof useRouter>
  state: HostScreenState
}) {
  const {
    client,
    connState,
    embedded,
    fetchWorktrees,
    forgetHostClient,
    hostCapabilities,
    hostStatusKnown,
    hostId,
    leaveHostList,
    listElsewhere,
    onRowPatched,
    pathname,
    router,
    state
  } = args
  const queryClient = useQueryClient()
  const {
    pinnedIds,
    setActionError,
    setConfirmRemoveHost,
    setOptimisticActiveWorktreeIdentity,
    setPinnedIds,
    serverWorkspaces,
    setNewWorktreeVisible,
    setServerNotice,
    setSleptIds,
    worktrees
  } = state

  // Route server-workspace actions through the desktop to their owning server.
  const clientForRow = useCallback(
    (item: Pick<Worktree, 'hostId'>) =>
      client && rpcClientForExecutionHost(client, hostCapabilities, item.hostId),
    [client, hostCapabilities]
  )

  // A removed host leaves unconditionally; this is the user's own leave, which a recording session holds first.
  const leaveHost = useCallback(() => {
    if (!holdSessionLeave()) {
      leaveHostList()
    }
  }, [leaveHostList])

  const openNativeLauncher = useNativeLauncher(router)
  const openLauncherOn = useCallback(
    (launcherHostId: string | undefined) => {
      if (!launcherHostId || !openNativeLauncher(launcherHostId)) {
        setNewWorktreeVisible(true)
      }
    },
    [openNativeLauncher, setNewWorktreeVisible]
  )
  const openNewWorktreeModal = useCallback(() => openLauncherOn(hostId), [hostId, openLauncherOn])
  const closeNewWorktreeModal = useCallback(
    () => setNewWorktreeVisible(false),
    [setNewWorktreeVisible]
  )

  const updateLocalPins = useCallback(
    (worktreeId: string, pinned: boolean) => {
      // Switch point: a feed-built list keeps no pin cache of its own.
      if (ORCA_SIDEBAR_INPUTS_IS_MAIN) {
        return
      }
      setPinnedIds((prev) => {
        const next = new Set(prev)
        if (pinned) {
          next.add(worktreeId)
        } else {
          next.delete(worktreeId)
        }
        if (hostId) {
          void savePinnedIds(hostId, next)
        }
        return next
      })
    },
    [hostId, setPinnedIds]
  )

  const { setWorktreePin, ...rowWrites } = useHostWorktreeRowWrites({
    clientForRow,
    hostId,
    onRowPatched,
    state,
    updateLocalPins
  })

  // A list drawn elsewhere holds its own rows, so only the pressed one says what the desktop has.
  const isRowPinned = useCallback(
    (row: Worktree) => (listElsewhere ? row.isPinned : isWorktreePinned(row, pinnedIds)),
    [listElsewhere, pinnedIds]
  )

  const togglePin = useCallback(
    (item: Worktree) => {
      // A list drawn elsewhere leaves this one unread, so the pressed row decides.
      const worktree =
        listElsewhere || item.hostId?.startsWith('runtime:')
          ? item
          : worktrees.find((w) => isSameWorktreeRow(w, item))
      const isPinned = worktree ? isRowPinned(worktree) : pinnedIds.has(item.worktreeId)
      setWorktreePin(item, !isPinned, isPinned)
    },
    [isRowPinned, listElsewhere, worktrees, pinnedIds, setWorktreePin]
  )

  const sleptRowExpiries = useRef(new Map<string, ReturnType<typeof setTimeout>>())
  const clearSleptRow = useCallback(
    (identity: string) => {
      clearTimeout(sleptRowExpiries.current.get(identity))
      sleptRowExpiries.current.delete(identity)
      setSleptIds((prev) => {
        if (!prev.has(identity)) {
          return prev
        }
        const next = new Set(prev)
        next.delete(identity)
        return next
      })
    },
    [setSleptIds]
  )

  const putWorktreeToSleep = useCallback(
    (item: Worktree) => {
      // Slept at the row's owner, as desktop does; the paired desktop would sleep its own same-id row.
      const rowClient = clientForRow(item)
      if (!rowClient) {
        return
      }
      const identity = getWorktreeRowIdentity(item)
      clearTimeout(sleptRowExpiries.current.get(identity))
      sleptRowExpiries.current.set(
        identity,
        setTimeout(() => clearSleptRow(identity), SLEPT_ROW_MAX_MS)
      )
      setSleptIds((prev) => new Set(prev).add(identity))
      void worktreeSleep
        .request(rowClient, { worktree: `id:${item.worktreeId}` })
        .then((reply) => worktreeSleep.interpret(reply).accepted)
        .catch(() => false)
        .then((accepted) => {
          // A refused sleep must not leave the row drawn asleep.
          if (!accepted) {
            clearSleptRow(identity)
          }
        })
    },
    [clearSleptRow, clientForRow, setSleptIds]
  )

  const workspaceRenameWrite = useHostMutation(workspaceRename, { hostId: hostId ?? '', client })
  const { mutate: mutateWorkspaceName } = workspaceRenameWrite
  // Written at the row's owner, as desktop does; empty text returns the label to automatic.
  const renameWorktree = useCallback(
    async (item: Worktree, displayName: string, onPhase?: (phase: HostMutationPhase) => void) => {
      await mutateWorkspaceName(
        { worktreeId: item.worktreeId, displayName },
        {
          // Re-routed per attempt: a reconnect replaces the host client under a lost reply.
          route: (hostClient) =>
            rpcClientForExecutionHost(hostClient, hostCapabilities, item.hostId),
          onPhase
        }
      )
      // An empty name goes back to one only the computer knows.
      if (displayName) {
        onRowPatched?.(item, { displayName })({ displayName })
      }
      void fetchWorktrees()
    },
    [mutateWorkspaceName, hostCapabilities, fetchWorktrees, onRowPatched]
  )

  const worktreeDelete = useHostWorktreeDelete({
    client,
    clientForRow,
    fetchWorktrees,
    hostId,
    listElsewhere,
    state
  })

  const handleRemoveHost = useCallback(async () => {
    if (!hostId) {
      return
    }
    try {
      await removeHostAndCloseClient(hostId, forgetHostClient, queryClient)
      leaveHostRoute(router)
    } catch (error) {
      if (isPageHostRemovalUnavailable(error)) {
        // Page removal is unsupported; do not offer a confirm or retry that cannot work.
        setActionError(removeHostErrorMessage(true))
        return
      }
      // Reopen the confirm after removal failure; ConfirmModal closes on confirm.
      setConfirmRemoveHost(true)
      // React Native Web Alert is a no-op; show a dismissible action error while keeping the list, header and confirm usable.
      setActionError(removeHostErrorMessage(false))
    }
  }, [hostId, router, forgetHostClient, queryClient, setActionError, setConfirmRemoveHost])

  const navigationSeqRef = useRef(0)

  // beforeNavigate runs unless the open session holds the leave, so a held tap leaves the target untouched.
  const navigateFromHostList = useCallback(
    (target: string, selectPane = false, beforeNavigate?: () => void) => {
      navigationSeqRef.current += 1
      if (!embedded) {
        beforeNavigate?.()
        router.push(target)
        return
      }
      // In the page every replace remounts the open session, even a pane tap, so only a no-op is not a leave.
      const noop = !selectPane && pathname === (target.split('?')[0] ?? target)
      if (!noop && holdSessionLeave()) {
        return
      }
      beforeNavigate?.()
      if (noop) {
        return
      }
      if (pathname === `/h/${hostId}`) {
        router.push(target)
        return
      }
      router.replace(target)
    },
    [embedded, hostId, pathname, router]
  )

  const openWorktreeSession = useCallback(
    // A row not listed yet (a bot's home just made) opens from these fields alone.
    // onArrive runs only once the open is accepted: a held leave keeps the target untouched.
    (item: OpenTarget, paneKey?: string, onArrive?: () => void) => {
      const server = serverWorkspaces.hosts.find((host) => host.hostId === item.hostId)
      if (server?.relay === 'update-needed') {
        setServerNotice(serverUpdateNeededNotice(server.label))
        return
      }
      const routeHost = workspaceRouteExecutionHost(client, hostCapabilities, item.hostId)
      if (routeHost === null) {
        return
      }
      // Use an empty missing hostId: the shell refuses /h//session, whereas the string undefined would name an accepted host.
      const executionHost = routeHost ? `&executionHost=${encodeURIComponent(routeHost)}` : ''
      const target = `/h/${encodeURIComponent(hostId ?? '')}/session/${encodeURIComponent(item.worktreeId)}?name=${encodeURIComponent(item.displayName || item.repo)}${executionHost}${paneKey ? `&paneKey=${encodeURIComponent(paneKey)}` : ''}&${BRIDGE_OPEN_INTENT_ROUTE_PARAM}=1`
      navigateFromHostList(target, Boolean(paneKey), () => {
        onArrive?.()
        clearSleptRow(getWorktreeRowIdentity(item))
        // Record this phone’s visit before navigation; a session opened in another page cannot publish its stored write back here.
        if (!ORCA_SIDEBAR_INPUTS_IS_MAIN) {
          setOptimisticActiveWorktreeIdentity(getWorktreeRowIdentity(item))
        } else if (hostId) {
          noteLastVisitedWorktree({ hostId, worktreeId: item.worktreeId, executionHost: routeHost })
        }
        const rowClient = clientForRow(item)
        if (rowClient && connState === 'connected') {
          activateTappedWorktree(rowClient, item.worktreeId)
        }
      })
    },
    [
      clearSleptRow,
      client,
      clientForRow,
      connState,
      hostCapabilities,
      hostId,
      navigateFromHostList,
      serverWorkspaces
    ]
  )

  const openFloatingWorkspace = useCallback(() => {
    // The floating sentinel has no worktree record to activate; tabs.list hydrates its host-owned tabs.
    navigateFromHostList(floatingWorkspaceSessionPath(hostId))
  }, [hostId, navigateFromHostList])

  return {
    ...worktreeDelete,
    ...useHostProjectRemoval({
      clientForRow,
      fetchWorktrees,
      hostCapabilities,
      hostStatusKnown,
      hostId,
      state
    }),
    ...rowWrites,
    handleRemoveHost,
    leaveHost,
    navigateFromHostList,
    navigationSeqRef,
    openFloatingWorkspace,
    openLauncherOn,
    openNewWorktreeModal,
    closeNewWorktreeModal,
    openWorktreeSession,
    putWorktreeToSleep,
    renameWorktree,
    workspaceRenameWrite,
    isRowPinned,
    togglePin
  }
}
