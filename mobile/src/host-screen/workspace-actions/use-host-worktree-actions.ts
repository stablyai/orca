import { useCallback } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { ORCA_SIDEBAR_INPUTS_IS_MAIN } from '../../../../src/shared/sidebar-list/feed/sidebar-inputs-switch'
import type { useRouter } from 'expo-router'
import { holdSessionLeave } from '../../session/session-leave-guard'
import { savePinnedIds } from '../../storage/preferences'
import type { useForgetHostClient } from '../../transport/connection/host-client-hooks'
import { removeHostAndCloseClient } from '../../host-catalog/host-removal-lifecycle'
import { isPageHostRemovalUnavailable } from '../../host-catalog/page-host-removal-refusal'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import { rpcClientForExecutionHost } from '../../worktree/execution-hosts/execution-host-scoped-rpc-client'
import type { ConnectionState } from '../../transport/connection/connection-state'
import { leaveHostRoute } from '../../host-route-exit'
import {
  getWorktreeRowIdentity,
  isSameWorktreeRow
} from '../../worktree/row-presentation/worktree-host-row-identity'
import { isWorktreePinned } from '../../worktree/workspace-list/workspace-list-sections'
import type { Worktree } from '../../worktree/workspace-list/workspace-list-types'
import { worktreePinWrite, worktreeSleep } from '../host-screen-operations'
import type { HostScreenState } from '../use-host-screen-state'
import { useHostWorktreeDelete } from './use-host-worktree-delete'
import { useHostWorktreeNavigation } from './use-host-worktree-navigation'
import { useHostWorktreeRowWrites } from './use-host-worktree-row-writes'
import { useHostMutation, type HostMutationPhase } from '../../query/host-mutation'
import { workspaceRename } from './workspace-rename-mutation'

export function useHostWorktreeActions(args: {
  client: RpcClient | null
  connState: ConnectionState
  embedded: boolean
  fetchWorktrees: (options?: { allowDuringModal?: boolean }) => Promise<void>
  forgetHostClient: ReturnType<typeof useForgetHostClient>
  hostCapabilities: readonly string[]
  hostId: string | undefined
  onSelectWorkspace?: () => void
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
    hostId,
    onSelectWorkspace,
    pathname,
    router,
    state
  } = args
  const queryClient = useQueryClient()
  const {
    pinnedIds,
    setActionError,
    setConfirmRemoveHost,
    setLastKnownWorktrees,
    setPinnedIds,
    setNewWorktreeVisible,
    setServerWorkspaces,
    setSleptIds,
    setWorktrees,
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
      leaveHostRoute(router)
    }
  }, [router])

  const openNewWorktreeModal = useCallback(
    () => setNewWorktreeVisible(true),
    [setNewWorktreeVisible]
  )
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
    [hostId]
  )

  const togglePin = useCallback(
    (item: Worktree) => {
      // Why: the desktop pins a server's workspace on that server (worktree.set at its owner).
      if (item.hostId?.startsWith('runtime:')) {
        const rowClient = clientForRow(item)
        if (!rowClient) {
          return
        }
        const isPinned = !item.isPinned
        setServerWorkspaces((prev) => ({
          ...prev,
          worktrees: prev.worktrees.map((w) =>
            isSameWorktreeRow(w, item) ? { ...w, isPinned } : w
          )
        }))
        void worktreePinWrite
          .request(rowClient, { worktree: `id:${item.worktreeId}`, isPinned })
          .catch(() => {})
        return
      }
      const { worktreeId } = item
      const worktree = worktrees.find((w) => w.worktreeId === worktreeId)
      const currentlyPinned = worktree
        ? isWorktreePinned(worktree, pinnedIds)
        : pinnedIds.has(worktreeId)
      const newPinned = !currentlyPinned

      setWorktrees((prev) =>
        prev.map((w) => (w.worktreeId === worktreeId ? { ...w, isPinned: newPinned } : w))
      )
      setLastKnownWorktrees((prev) =>
        prev.map((w) => (w.worktreeId === worktreeId ? { ...w, isPinned: newPinned } : w))
      )

      updateLocalPins(worktreeId, newPinned)

      if (client) {
        worktreePinWrite
          .request(client, {
            worktree: `id:${worktreeId}`,
            isPinned: newPinned
          })
          .catch(() => {})
      }
    },
    [client, clientForRow, worktrees, pinnedIds, updateLocalPins]
  )

  const putWorktreeToSleep = useCallback(
    (item: Worktree) => {
      // Slept at the row's owner, as desktop does; the paired desktop would sleep its own same-id row.
      const rowClient = clientForRow(item)
      if (!rowClient) {
        return
      }
      const identity = getWorktreeRowIdentity(item)
      setSleptIds((prev) => new Set(prev).add(identity))
      void worktreeSleep
        .request(rowClient, { worktree: `id:${item.worktreeId}` })
        .then((reply) => worktreeSleep.interpret(reply).accepted)
        .catch(() => false)
        .then((accepted) => {
          // A refused sleep must not leave the row drawn asleep.
          if (!accepted) {
            setSleptIds((prev) => {
              const next = new Set(prev)
              next.delete(identity)
              return next
            })
          }
        })
    },
    [clientForRow, setSleptIds]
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
      void fetchWorktrees()
    },
    [mutateWorkspaceName, hostCapabilities, fetchWorktrees]
  )

  const worktreeDelete = useHostWorktreeDelete({ client, clientForRow, fetchWorktrees, state })
  const rowWrites = useHostWorktreeRowWrites({ clientForRow, state })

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
        setActionError(error.message)
        return
      }
      // Reopen the confirm after removal failure; ConfirmModal closes on confirm.
      setConfirmRemoveHost(true)
      // React Native Web Alert is a no-op; show a dismissible action error while keeping the list, header and confirm usable.
      setActionError('Could not remove host. Please try again.')
    }
  }, [hostId, router, forgetHostClient, queryClient, setActionError, setConfirmRemoveHost])

  const navigation = useHostWorktreeNavigation({
    client,
    clientForRow,
    connState,
    embedded,
    hostCapabilities,
    hostId,
    onSelectWorkspace,
    pathname,
    router,
    state
  })

  return {
    ...worktreeDelete,
    ...rowWrites,
    ...navigation,
    handleRemoveHost,
    leaveHost,
    openNewWorktreeModal,
    closeNewWorktreeModal,
    putWorktreeToSleep,
    renameWorktree,
    workspaceRenameWrite,
    togglePin
  }
}

export type HostWorktreeActions = ReturnType<typeof useHostWorktreeActions>
