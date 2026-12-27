import { useCallback, useRef, useState } from 'react'
import type { PersistedTrustedOrcaHooks } from '../../../../src/shared/workspace-setup/orca-yaml-hook-types'
import { ARCHIVE_HOOK_FAILED_REMOVAL_CODE } from '../../../../src/shared/worktree/removal/archive-hook-removal-gate'
import { translate } from '../../i18n/mobile-i18n'

export function removeHostErrorMessage(unavailable: boolean): string {
  return unavailable
    ? translate(
        'host.removalRefusal.useAppHostList',
        'Remove this host from the host list in the Orca app.'
      )
    : translate(
        'hostScreen.worktreeActions.removeHostFailed',
        'Could not remove host. Please try again.'
      )
}
import type { OrcaHookTrustPrompt } from '../../components/hook-trust/OrcaHookTrustDrawer'
import { persistOrcaHookTrustApproval } from '../../new-workspace/creation/setup-hook-trust'
import { triggerError, triggerMediumImpact } from '../../platform/haptics/haptics'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import { isRpcDeliveryUnknown } from '../../transport/rpc/rpc-delivery-ambiguity'
import { requestWorktreeRemove } from './worktree-remove-request'
import { removeWorktreeRow } from '../../worktree/row-presentation/worktree-host-row-identity'
import type { Worktree } from '../../worktree/workspace-list/workspace-list-types'
import type { HostScreenState } from '../use-host-screen-state'
import { useWorktreeDeleteFailure } from './use-worktree-delete-failure'
import { decideArchiveHookRun } from './archive-hook-run-decision'

// Keep the clients the delete started on, so a host switch cannot redirect a pending approval.
export type RowClients = { rowClient: RpcClient; desktopClient: RpcClient }

/** Whether `client` is still on the connection it had when the user pressed; false at once if it had none. */
function sameConnectionCheck(client: RpcClient): () => boolean {
  const connectedAt = client.getLastConnectedAt()
  const generation = client.getGeneration?.()
  return () =>
    client.getState() === 'connected' &&
    client.getLastConnectedAt() === connectedAt &&
    client.getGeneration?.() === generation
}

function unreachableError(): Error {
  return new Error(
    translate('common.loadError.unreachable', "Couldn't reach the desktop. Try again.")
  )
}

// Delete Anyway's explicit waiver for a failed hook, carried through the trust prompt.
type ArchiveHookWaiver = { allowFailedArchiveHook?: true }

export type ArchiveHookTrustRequest = RowClients & {
  item: Worktree
  prompt: OrcaHookTrustPrompt
  trust: PersistedTrustedOrcaHooks
  repos: readonly { id: string }[] | null
  waiver: ArchiveHookWaiver
}

export type ArchiveHookFailure = RowClients & {
  item: Worktree
  message: string
  /** The script content approved for this delete, so Delete Anyway doesn't ask again. */
  approvedArchiveHash?: string
}

export function useHostWorktreeDelete(args: {
  client: RpcClient | null
  clientForRow: (item: Worktree) => RpcClient | null
  fetchWorktrees: () => Promise<void>
  state: HostScreenState
}) {
  const { client, clientForRow, fetchWorktrees, state } = args
  const { reportDeleteFailure, reportWorktreeKept, ...deleteFailure } =
    useWorktreeDeleteFailure(client)
  const {
    clientRef,
    desktopRepos,
    serverWorkspaces,
    setActionError,
    setLastKnownWorktrees,
    setWorktrees
  } = state
  const [archiveTrustRequest, setArchiveTrustRequestState] =
    useState<ArchiveHookTrustRequest | null>(null)
  // Read synchronously when a second delete resolves while a prompt is up.
  const archiveTrustRequestRef = useRef<ArchiveHookTrustRequest | null>(null)
  const setArchiveTrustRequest = useCallback((request: ArchiveHookTrustRequest | null) => {
    archiveTrustRequestRef.current = request
    setArchiveTrustRequestState(request)
  }, [])
  const [archiveHookFailure, setArchiveHookFailure] = useState<ArchiveHookFailure | null>(null)
  // A prompt or failure belongs to the desktop it started on; after a host switch it is gone, never acted on.
  const onThisDesktop = useCallback(
    <Entry extends RowClients>(entry: Entry | null) =>
      entry && client && entry.desktopClient === client ? entry : null,
    [client]
  )

  const hideRow = useCallback((item: Worktree) => {
    const removeFromList = (list: Worktree[]) => removeWorktreeRow(list, item)
    setWorktrees(removeFromList)
    setLastKnownWorktrees(removeFromList)
  }, [])
  const restoreRow = useCallback((item: Worktree, clients: RowClients) => {
    // After a host switch the list is another desktop's; the old desktop's row must not join it.
    if (clients.desktopClient !== clientRef.current) {
      return
    }
    // Server rows live in serverWorkspaces, not the desktop's lists; a poll may also have re-added the row.
    if (item.hostId?.startsWith('runtime:')) {
      return
    }
    const putBack = (list: Worktree[]) => [...removeWorktreeRow(list, item), item]
    setWorktrees(putBack)
    setLastKnownWorktrees(putBack)
  }, [])

  const reportUnreachable = useCallback(
    (item: Worktree, clients: RowClients) => {
      triggerError()
      reportDeleteFailure(clients.desktopClient, item, unreachableError())
    },
    [reportDeleteFailure]
  )

  const removeWorktree = useCallback(
    async (
      item: Worktree,
      clients: RowClients,
      hooks: ArchiveHookWaiver & { runHooks: boolean },
      sameConnection: () => boolean,
      approvedArchiveHash?: string
    ) => {
      hideRow(item)
      try {
        const result = await requestWorktreeRemove(clients.rowClient, item, hooks, () => {
          if (!sameConnection()) {
            throw unreachableError()
          }
        })
        if (result.accepted) {
          return
        }
        triggerError()
        restoreRow(item, clients)
        if (result.kept) {
          reportWorktreeKept(clients.desktopClient, item, result.kept)
        } else if (result.refusal?.code === ARCHIVE_HOOK_FAILED_REMOVAL_CODE) {
          setArchiveHookFailure({
            rowClient: clients.rowClient,
            desktopClient: clients.desktopClient,
            item,
            message: result.refusal.message,
            ...(approvedArchiveHash ? { approvedArchiveHash } : {})
          })
        } else {
          reportDeleteFailure(clients.desktopClient, item, result.refusal)
        }
      } catch (error) {
        triggerError()
        restoreRow(item, clients)
        reportDeleteFailure(
          clients.desktopClient,
          item,
          // Any other rejection means the request never left the phone.
          error instanceof Error && isRpcDeliveryUnknown(error) ? error : unreachableError()
        )
      } finally {
        void fetchWorktrees()
      }
    },
    [fetchWorktrees, hideRow, reportDeleteFailure, reportWorktreeKept, restoreRow]
  )

  // Every attempt, Delete Anyway included, re-reads the script: it may have changed since approval.
  const deleteWithArchiveTrust = useCallback(
    async (
      item: Worktree,
      clients: RowClients,
      waiver: ArchiveHookWaiver,
      approvedArchiveHash?: string
    ) => {
      const sameConnection = sameConnectionCheck(clients.desktopClient)
      if (!sameConnection()) {
        reportUnreachable(item, clients)
        return
      }
      // Hide at once, as before trust was asked; the row returns if the delete is cancelled.
      hideRow(item)
      // Count each server-owned repo once: an always-trust must not cover a same-id repo on another host.
      const serverRepos = new Map(
        serverWorkspaces.worktrees.map((row) => [
          `${row.hostId}\0${row.repoId}`,
          { id: row.repoId }
        ])
      )
      const decision = await decideArchiveHookRun({
        ...clients,
        // Without the desktop's catalog a same-id repo elsewhere can't be ruled out, so only an exact-script approval counts.
        repos: desktopRepos.length > 0 ? [...desktopRepos, ...serverRepos.values()] : null,
        item,
        approvedArchiveHash
      })
      if (decision.kind === 'unreachable' || !sameConnection()) {
        restoreRow(item, clients)
        reportUnreachable(item, clients)
        return
      }
      if (decision.kind !== 'ask') {
        await removeWorktree(
          item,
          clients,
          { runHooks: decision.kind === 'run', ...waiver },
          sameConnection,
          decision.kind === 'run' ? approvedArchiveHash : undefined
        )
        return
      }
      // One prompt at a time; a later delete waiting on trust is left undone.
      if (onThisDesktop(archiveTrustRequestRef.current)) {
        restoreRow(item, clients)
        return
      }
      setArchiveTrustRequest({
        ...clients,
        item,
        prompt: decision.prompt,
        trust: decision.trust,
        repos: decision.repos,
        waiver
      })
    },
    [
      desktopRepos,
      hideRow,
      onThisDesktop,
      removeWorktree,
      reportUnreachable,
      restoreRow,
      serverWorkspaces,
      setArchiveTrustRequest
    ]
  )

  const handleDeleteWorktree = useCallback(
    async (item: Worktree) => {
      const rowClient = clientForRow(item)
      if (!client || !rowClient) {
        setActionError(unreachableError().message)
        return
      }
      // The confirm press; the row hides at once, so a later success would buzz on nothing.
      triggerMediumImpact()
      await deleteWithArchiveTrust(item, { rowClient, desktopClient: client }, {})
    },
    [client, clientForRow, deleteWithArchiveTrust, setActionError]
  )

  // Taken synchronously so a second tap on the drawer finds nothing to act on.
  const takeArchiveTrustRequest = useCallback(() => {
    const request = onThisDesktop(archiveTrustRequestRef.current)
    setArchiveTrustRequest(null)
    return request
  }, [onThisDesktop, setArchiveTrustRequest])

  // An answer that will delete: refused, with the row back, once the computer is out of reach.
  const takeArchiveTrustAnswer = useCallback(() => {
    const request = takeArchiveTrustRequest()
    if (!request) {
      return null
    }
    const sameConnection = sameConnectionCheck(request.desktopClient)
    if (!sameConnection()) {
      restoreRow(request.item, request)
      reportUnreachable(request.item, request)
      return null
    }
    return { request, sameConnection }
  }, [reportUnreachable, restoreRow, takeArchiveTrustRequest])

  const approveArchiveTrust = useCallback(
    async (alwaysTrust: boolean) => {
      const answer = takeArchiveTrustAnswer()
      if (!answer) {
        return
      }
      const { request, sameConnection } = answer
      try {
        await persistOrcaHookTrustApproval({
          client: request.desktopClient,
          trust: request.trust,
          repos: request.repos,
          repoId: request.prompt.repoId,
          contentHash: request.prompt.contentHash,
          alwaysTrust,
          kind: 'archive'
        })
      } catch (error) {
        restoreRow(request.item, request)
        setActionError(
          error instanceof Error
            ? error.message
            : translate(
                'hostScreen.worktreeDelete.trustArchiveScriptFailed',
                'Failed to trust archive script.'
              )
        )
        return
      }
      await removeWorktree(
        request.item,
        request,
        { runHooks: true, ...request.waiver },
        sameConnection,
        request.prompt.contentHash
      )
    },
    [removeWorktree, restoreRow, setActionError, takeArchiveTrustAnswer]
  )

  const skipArchiveHook = useCallback(() => {
    const answer = takeArchiveTrustAnswer()
    if (answer) {
      const { request, sameConnection } = answer
      void removeWorktree(request.item, request, { runHooks: false }, sameConnection)
    }
  }, [removeWorktree, takeArchiveTrustAnswer])

  const cancelArchiveTrust = useCallback(() => {
    const request = takeArchiveTrustRequest()
    if (request) {
      restoreRow(request.item, request)
    }
  }, [restoreRow, takeArchiveTrustRequest])

  const visibleFailure = onThisDesktop(archiveHookFailure)

  // Desktop's Delete Anyway: rerun the trusted hook with an explicit waiver for its failure.
  const deleteDespiteArchiveHookFailure = useCallback(() => {
    if (visibleFailure) {
      void deleteWithArchiveTrust(
        visibleFailure.item,
        visibleFailure,
        { allowFailedArchiveHook: true },
        visibleFailure.approvedArchiveHash
      )
    }
  }, [visibleFailure, deleteWithArchiveTrust])

  const dismissArchiveHookFailure = useCallback(() => setArchiveHookFailure(null), [])

  return {
    ...deleteFailure,
    archiveHookFailure: visibleFailure,
    archiveTrustRequest: onThisDesktop(archiveTrustRequest),
    approveArchiveTrust,
    cancelArchiveTrust,
    deleteDespiteArchiveHookFailure,
    dismissArchiveHookFailure,
    handleDeleteWorktree,
    skipArchiveHook
  }
}
