import { useCallback, useEffect, useRef, useState } from 'react'
import type { PersistedTrustedOrcaHooks } from '#shared/workspace-setup/orca-yaml-hook-types'
import { ARCHIVE_HOOK_FAILED_REMOVAL_CODE } from '#shared/worktree/removal/archive-hook-removal-gate'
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
import {
  HookTrustUnansweredError,
  persistOrcaHookTrustApproval
} from '../../new-workspace/creation/setup-hook-trust'
import { triggerError } from '../../platform/haptics/haptics'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import { isRpcDeliveryUnknown } from '../../transport/rpc/rpc-delivery-ambiguity'
import { requestWorktreeRemove } from './worktree-remove-request'
import { markRowDelete } from '../../worktree/catalog/row-deletes'
import type { Worktree } from '../../worktree/workspace-list/workspace-list-types'
import type { HostScreenState } from '../use-host-screen-state'
import { useWorktreeDeleteFailure } from './use-worktree-delete-failure'
import { decideArchiveHookRun } from './archive-hook-run-decision'

// Keep the clients the delete started on, so a host switch cannot redirect a pending approval.
export type RowClients = { hostId: string; rowClient: RpcClient; desktopClient: RpcClient }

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
    translate('common.loadError.unreachable', "Couldn't reach your computer. Try again.")
  )
}

/** The computer may be connected while the row's own server is not. */
function rowUnreachableError(desktopClient: RpcClient): Error {
  return desktopClient.getState() === 'connected'
    ? new Error(translate('hostMutation.serverUnreachable', "Its server can't be reached."))
    : unreachableError()
}

// A lost reply stays marked, so the list decides whether the workspace is gone.
function removalFailure(error: unknown): Error {
  return error instanceof Error && isRpcDeliveryUnknown(error) ? error : unreachableError()
}

function trustSaveMessage(error: unknown): string {
  return error instanceof Error
    ? error.message
    : translate(
        'hostScreen.worktreeDelete.trustArchiveScriptFailed',
        'Failed to trust archive script.'
      )
}

function refuseUnless(sameConnection: () => boolean): () => void {
  return () => {
    if (!sameConnection()) {
      throw unreachableError()
    }
  }
}

function useUnreachableReport(
  report: ReturnType<typeof useWorktreeDeleteFailure>['reportDeleteFailure']
) {
  return useCallback(
    (item: Worktree, clients: Pick<RowClients, 'desktopClient'>, error = unreachableError()) => {
      triggerError()
      report(clients.desktopClient, item, error)
    },
    [report]
  )
}

const skipHooks = { runHooks: false }

/** Whole-project trust covers later versions too, so it names none. */
function runApproved(approvedArchiveHash: string | undefined) {
  return { runHooks: true, ...(approvedArchiveHash ? { approvedArchiveHash } : {}) }
}

function restoreRow({ hostId, item }: Pick<RowClients, 'hostId'> & { item: Worktree }): void {
  markRowDelete(hostId, item, 'failed')
}

// What the user accepted, carried through the trust prompt: losing the changes the confirm named, and Delete Anyway's
// explicit waiver for a failed hook.
type DeleteWaiver = { force: boolean; allowFailedArchiveHook?: true }

export type ArchiveHookTrustRequest = RowClients & {
  item: Worktree
  prompt: OrcaHookTrustPrompt
  trust: PersistedTrustedOrcaHooks
  repos: readonly { id: string }[] | null
  waiver: DeleteWaiver
  /** Approved, while the script is read again. */
  checking?: true
}

export type ArchiveHookFailure = RowClients & {
  item: Worktree
  force: boolean
  message: string
  /** The script content approved for this delete, so Delete Anyway doesn't ask again. */
  approvedArchiveHash?: string
}

export function useHostWorktreeDelete(args: {
  client: RpcClient | null
  clientForRow: (item: Worktree) => RpcClient | null
  fetchWorktrees: () => Promise<void>
  hostId: string | undefined
  listElsewhere: boolean
  state: HostScreenState
}) {
  const { client, clientForRow, fetchWorktrees, hostId, listElsewhere, state } = args
  const { reportDeleteFailure, reportWorktreeKept, ...deleteFailure } = useWorktreeDeleteFailure(
    client,
    state
  )
  const reportUnreachable = useUnreachableReport(reportDeleteFailure)
  const { clientRef, desktopRepos, serverWorkspaces, setActionError } = state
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

  // A prompt its replaced client left behind can't be answered, so the row comes back.
  useEffect(() => {
    if (archiveTrustRequest && !onThisDesktop(archiveTrustRequest)) {
      setArchiveTrustRequest(null)
      restoreRow(archiveTrustRequest)
    }
  }, [archiveTrustRequest, onThisDesktop, setArchiveTrustRequest])

  // Leaving takes the prompt along, and one still on its way never shows: both leave the workspace as it was.
  const screenGoneRef = useRef(false)
  useEffect(() => {
    screenGoneRef.current = false
    return () => {
      screenGoneRef.current = true
      if (archiveTrustRequestRef.current) {
        restoreRow(archiveTrustRequestRef.current)
        setArchiveTrustRequest(null)
      }
    }
  }, [setArchiveTrustRequest])

  const removeWorktree = useCallback(
    async (
      item: Worktree,
      clients: RowClients,
      options: DeleteWaiver & { runHooks: boolean },
      sameConnection: () => boolean,
      approvedArchiveHash?: string
    ) => {
      markRowDelete(clients.hostId, item, 'asked')
      try {
        const beforeSend = refuseUnless(sameConnection)
        const result = await requestWorktreeRemove(clients.rowClient, item, options, beforeSend)
        if (result.accepted) {
          markRowDelete(clients.hostId, item, 'accepted')
          return
        }
        triggerError()
        restoreRow({ ...clients, item })
        if (result.kept) {
          reportWorktreeKept(clients.desktopClient, item, result.kept)
        } else if (result.refusal?.code === ARCHIVE_HOOK_FAILED_REMOVAL_CODE) {
          setArchiveHookFailure({
            hostId: clients.hostId,
            rowClient: clients.rowClient,
            desktopClient: clients.desktopClient,
            item,
            force: options.force,
            message: result.refusal.message,
            ...(approvedArchiveHash ? { approvedArchiveHash } : {})
          })
        } else {
          reportDeleteFailure(clients.desktopClient, item, result.refusal)
        }
      } catch (error) {
        triggerError()
        restoreRow({ ...clients, item })
        reportDeleteFailure(clients.desktopClient, item, removalFailure(error))
      } finally {
        void fetchWorktrees()
      }
    },
    [fetchWorktrees, reportDeleteFailure, reportWorktreeKept]
  )

  // Every attempt, Delete Anyway included, re-reads the script: it may have changed since approval.
  const deleteWithArchiveTrust = useCallback(
    async (
      item: Worktree,
      clients: RowClients,
      waiver: DeleteWaiver,
      approvedArchiveHash?: string
    ) => {
      const sameConnection = sameConnectionCheck(clients.desktopClient)
      if (!sameConnection()) {
        reportUnreachable(item, clients)
        return
      }
      // Hide at once, as before trust was asked; the row returns if the delete is cancelled.
      markRowDelete(clients.hostId, item, 'asked')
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
        // A list drawn elsewhere never reads every host's repos.
        repos:
          desktopRepos.length > 0 && !listElsewhere
            ? [...desktopRepos, ...serverRepos.values()]
            : null,
        item,
        approvedArchiveHash
      })
      if (decision.kind === 'unreachable' || !sameConnection()) {
        restoreRow({ ...clients, item })
        reportUnreachable(item, clients)
        return
      }
      if (decision.kind !== 'ask') {
        await removeWorktree(
          item,
          clients,
          {
            ...(decision.kind === 'run' ? runApproved(decision.approvedArchiveHash) : skipHooks),
            ...waiver
          },
          sameConnection,
          decision.kind === 'run' ? approvedArchiveHash : undefined
        )
        return
      }
      // One prompt at a time, for the computer on screen; another delete waiting on trust is left undone.
      if (
        screenGoneRef.current ||
        clients.desktopClient !== clientRef.current ||
        onThisDesktop(archiveTrustRequestRef.current)
      ) {
        restoreRow({ ...clients, item })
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
      clientRef,
      desktopRepos,
      listElsewhere,
      onThisDesktop,
      removeWorktree,
      reportUnreachable,
      serverWorkspaces,
      setArchiveTrustRequest
    ]
  )

  const handleDeleteWorktree = useCallback(
    async (item: Worktree, force: boolean) => {
      const rowClient = clientForRow(item)
      if (!client || !hostId) {
        triggerError()
        setActionError(unreachableError().message)
      } else if (!rowClient) {
        reportUnreachable(item, { desktopClient: client }, rowUnreachableError(client))
      } else {
        await deleteWithArchiveTrust(item, { hostId, rowClient, desktopClient: client }, { force })
      }
    },
    [client, clientForRow, deleteWithArchiveTrust, hostId, reportUnreachable, setActionError]
  )

  // Taken synchronously so a second tap on the drawer finds nothing to act on.
  const takeArchiveTrustRequest = useCallback(() => {
    const request = onThisDesktop(archiveTrustRequestRef.current)
    setArchiveTrustRequest(null)
    return request
  }, [onThisDesktop, setArchiveTrustRequest])

  const approveArchiveTrust = useCallback(
    async (alwaysTrust: boolean) => {
      const request = onThisDesktop(archiveTrustRequest)
      // Only the script on screen can be approved, and once.
      if (!request || request.checking || request !== archiveTrustRequestRef.current) {
        return
      }
      const sameConnection = sameConnectionCheck(request.desktopClient)
      const checking: ArchiveHookTrustRequest = { ...request, checking: true }
      setArchiveTrustRequest(checking)
      const approvedArchiveHash = request.prompt.contentHash
      const decision = await decideArchiveHookRun({ ...request, approvedArchiveHash })
      // Closed, or replaced by another computer's prompt: this approval no longer counts.
      if (archiveTrustRequestRef.current !== checking) {
        return
      }
      if (decision.kind === 'ask' && sameConnection()) {
        setArchiveTrustRequest({ ...request, prompt: decision.prompt, trust: decision.trust })
        return
      }
      setArchiveTrustRequest(null)
      // Only the approved script goes ahead: one that is gone must not mean deleting without it.
      if (
        decision.kind !== 'run' ||
        decision.approvedArchiveHash !== approvedArchiveHash ||
        !sameConnection()
      ) {
        restoreRow(request)
        const answered = decision.kind !== 'unreachable' && sameConnection()
        const error = answered ? new Error(trustSaveMessage(null)) : undefined
        reportUnreachable(request.item, request, error)
        return
      }
      try {
        await persistOrcaHookTrustApproval({
          client: request.desktopClient,
          trust: request.trust,
          repos: request.repos,
          repoId: request.prompt.repoId,
          contentHash: request.prompt.contentHash,
          alwaysTrust: alwaysTrust && !listElsewhere,
          kind: 'archive',
          guard: { failWhenDisconnected: true, beforeSend: refuseUnless(sameConnection) }
        })
      } catch (error) {
        restoreRow(request)
        if (error instanceof HookTrustUnansweredError) {
          reportUnreachable(request.item, request)
        } else {
          setActionError(trustSaveMessage(error))
        }
        return
      }
      const runOnly = alwaysTrust && !request.prompt.versionOnly ? undefined : approvedArchiveHash
      await removeWorktree(
        request.item,
        request,
        { ...runApproved(runOnly), ...request.waiver },
        sameConnection,
        runOnly
      )
    },
    [
      archiveTrustRequest,
      listElsewhere,
      onThisDesktop,
      removeWorktree,
      reportUnreachable,
      setActionError,
      setArchiveTrustRequest
    ]
  )

  const skipArchiveHook = useCallback(() => {
    // Run once was pressed first; only closing the prompt takes that back.
    const request = archiveTrustRequestRef.current?.checking ? null : takeArchiveTrustRequest()
    if (request) {
      const sameConnection = sameConnectionCheck(request.desktopClient)
      const options = { ...request.waiver, runHooks: false }
      void removeWorktree(request.item, request, options, sameConnection)
    }
  }, [removeWorktree, takeArchiveTrustRequest])

  const cancelArchiveTrust = useCallback(() => {
    const request = takeArchiveTrustRequest()
    if (request) {
      restoreRow(request)
    }
  }, [takeArchiveTrustRequest])

  const visibleFailure = onThisDesktop(archiveHookFailure)

  // Desktop's Delete Anyway: rerun the trusted hook with an explicit waiver for its failure.
  const deleteDespiteArchiveHookFailure = useCallback(() => {
    if (visibleFailure) {
      void deleteWithArchiveTrust(
        visibleFailure.item,
        visibleFailure,
        { force: visibleFailure.force, allowFailedArchiveHook: true },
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
    cancelArchiveTrustCheck: () => archiveTrustRequestRef.current?.checking && cancelArchiveTrust(),
    deleteDespiteArchiveHookFailure,
    dismissArchiveHookFailure,
    handleDeleteWorktree,
    skipArchiveHook
  }
}
