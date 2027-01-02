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
import { useWorktreeDeleteFailure, type WorktreeDeleteFailure } from './use-worktree-delete-failure'
import { decideArchiveHookRun, type ArchiveHookDecision } from './archive-hook-run-decision'
import { createDeleteLine } from './delete-line'
import { losesCloudVm, wasCloudVmLossAccepted } from './workspace-cloud-vm-loss'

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

/** Names the row's server only when its own script read got no answer over a connection that held. */
function unreadError(decision: ArchiveHookDecision, clients: RowClients, held: boolean): Error {
  const scriptUnread = decision.kind === 'unreachable' && decision.read === 'script'
  return held && scriptUnread && clients.rowClient !== clients.desktopClient
    ? rowUnreachableError(clients.desktopClient)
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

/** One press of Delete, kept as it was made: waiting never gives it a newer row or connection. */
type PressedDelete = RowClients & {
  item: Worktree
  waiver: DeleteWaiver
  approvedArchiveHash?: string
  /** Made at the press, so it also tells one press from another. */
  sameConnection: () => boolean
  /** The line it has waited in, its row back in the list. */
  waitedIn?: object
}

type ArchiveHookTrustRequest = PressedDelete & {
  prompt: OrcaHookTrustPrompt
  trust: PersistedTrustedOrcaHooks
  repos: readonly { id: string }[] | null
  /** Approved, while the script is read again. */
  checking?: true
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
  const { reportDeleteFailure, reportScriptFailure, reportWorktreeKept, ...deleteFailure } =
    useWorktreeDeleteFailure(client, state)
  const reportUnreachable = useUnreachableReport(reportDeleteFailure)
  const { clientRef, desktopRepos, serverWorkspaces, setActionError } = state
  const { setActionTarget, setConfirmDelete } = state
  // The question Delete on a failure brought up, whose own Delete goes on despite the script.
  const askedAgainRef = useRef<{ row: Worktree; approvedArchiveHash?: string } | null>(null)
  const [archiveTrustRequest, setArchiveTrustRequestState] =
    useState<ArchiveHookTrustRequest | null>(null)
  // Read synchronously when a second delete resolves while a prompt is up.
  const archiveTrustRequestRef = useRef<ArchiveHookTrustRequest | null>(null)
  const setArchiveTrustRequest = useCallback((request: ArchiveHookTrustRequest | null) => {
    archiveTrustRequestRef.current = request
    setArchiveTrustRequestState(request)
  }, [])
  // A prompt belongs to the desktop it started on; after a host switch it is gone, never acted on.
  const onThisDesktop = useCallback(
    <Entry extends RowClients>(entry: Entry | null) =>
      entry && client && entry.desktopClient === client ? entry : null,
    [client]
  )

  const isAsking = useCallback(
    () => archiveTrustRequestRef.current?.desktopClient === clientRef.current,
    [clientRef]
  )

  // Leaving, or another computer, ends the prompt and the line for good; their rows are listed already. Coming back
  // starts a new line, so a delete still being read for the old one stays dropped. Null once the screen is left.
  const lineRef = useRef<ReturnType<typeof createDeleteLine<PressedDelete>> | null>(null)
  useEffect(() => {
    lineRef.current = createDeleteLine()
    return () => {
      lineRef.current = null
      setArchiveTrustRequest(null)
    }
  }, [client, setArchiveTrustRequest])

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
          reportScriptFailure(clients, item, result.refusal, options.force, approvedArchiveHash)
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
    [fetchWorktrees, reportDeleteFailure, reportScriptFailure, reportWorktreeKept]
  )

  // Every attempt, Delete Anyway included, re-reads the script: it may have changed since approval.
  const decideDelete = useCallback(
    async (pressed: PressedDelete) => {
      const { item, desktopClient, sameConnection, waiver, approvedArchiveHash, waitedIn } = pressed
      const isHere = () => desktopClient === clientRef.current
      // A delete that waited is listed already.
      const relist = () => !waitedIn && restoreRow(pressed)
      // Only one that waited is dropped: a fresh press with nothing to ask goes on after the screen is left.
      const mayGoOn = () =>
        !waitedIn || (waitedIn === lineRef.current && isHere() && sameConnection())
      if (!mayGoOn()) {
        return
      }
      // Count each server-owned repo once: an always-trust must not cover a same-id repo on another host.
      const serverRepos = new Map(
        serverWorkspaces.worktrees.map((row) => [
          `${row.hostId}\0${row.repoId}`,
          { id: row.repoId }
        ])
      )
      const decision = await decideArchiveHookRun({
        ...pressed,
        // Without the desktop's catalog a same-id repo elsewhere can't be ruled out, so only an exact-script approval counts.
        // A list drawn elsewhere never reads every host's repos.
        repos:
          desktopRepos.length > 0 && !listElsewhere
            ? [...desktopRepos, ...serverRepos.values()]
            : null
      })
      if (!mayGoOn()) {
        return
      }
      if (decision.kind === 'unreachable' || !sameConnection()) {
        relist()
        reportUnreachable(item, pressed, unreadError(decision, pressed, sameConnection()))
        return
      }
      if (decision.kind !== 'ask') {
        // Not awaited: the next in line starts once this one is decided.
        void removeWorktree(
          item,
          pressed,
          {
            ...(decision.kind === 'run' ? runApproved(decision.approvedArchiveHash) : skipHooks),
            ...waiver
          },
          sameConnection,
          decision.kind === 'run' ? approvedArchiveHash : undefined
        )
        return
      }
      // It stays listed while it asks or waits.
      relist()
      const line = lineRef.current
      if (!line || !isHere()) {
        return
      }
      if (!isAsking()) {
        const { prompt, trust, repos } = decision
        setArchiveTrustRequest({ ...pressed, prompt, trust, repos })
      } else if (waitedIn) {
        line.putBack(pressed)
      } else {
        line.add({ ...pressed, waitedIn: line })
      }
    },
    [
      clientRef,
      desktopRepos,
      isAsking,
      listElsewhere,
      removeWorktree,
      reportUnreachable,
      serverWorkspaces,
      setArchiveTrustRequest
    ]
  )
  const startNext = useCallback(
    (line = lineRef.current) => void line?.startNext(isAsking, decideDelete),
    [decideDelete, isAsking]
  )

  const pressDelete = useCallback(
    async (press: Omit<PressedDelete, 'sameConnection'>) => {
      const sameConnection = sameConnectionCheck(press.desktopClient)
      if (!sameConnection()) {
        reportUnreachable(press.item, press)
        return
      }
      // Hide at once, as before trust was asked; the row returns if the delete asks, waits or stops.
      markRowDelete(press.hostId, press.item, 'asked')
      await decideDelete({ ...press, sameConnection })
    },
    [decideDelete, reportUnreachable]
  )

  const handleDeleteWorktree = useCallback(
    async (item: Worktree, force: boolean) => {
      const rowClient = clientForRow(item)
      const again = askedAgainRef.current?.row === item ? askedAgainRef.current : null
      askedAgainRef.current = null
      if (!client || !hostId) {
        triggerError()
        setActionError(unreachableError().message)
      } else if (!rowClient) {
        reportUnreachable(item, { desktopClient: client }, rowUnreachableError(client))
      } else {
        await pressDelete({
          item,
          hostId,
          rowClient,
          desktopClient: client,
          waiver: again ? { force, allowFailedArchiveHook: true } : { force },
          approvedArchiveHash: again?.approvedArchiveHash
        })
      }
    },
    [client, clientForRow, hostId, pressDelete, reportUnreachable, setActionError]
  )

  // Taken synchronously so a second tap on the drawer finds nothing to act on, and only for the press on screen
  // when this was drawn, so a late close finds a newer prompt and leaves it.
  const takeArchiveTrustRequest = useCallback(() => {
    const request = onThisDesktop(archiveTrustRequestRef.current)
    if (!request || request.sameConnection !== archiveTrustRequest?.sameConnection) {
      return null
    }
    setArchiveTrustRequest(null)
    return request
  }, [archiveTrustRequest, onThisDesktop, setArchiveTrustRequest])

  const approveArchiveTrust = useCallback(
    async (alwaysTrust: boolean) => {
      const request = onThisDesktop(archiveTrustRequest)
      // Only the script on screen can be approved, and once.
      if (!request || request.checking || request !== archiveTrustRequestRef.current) {
        return
      }
      const sameConnection = sameConnectionCheck(request.desktopClient)
      // An answer saved late, after a switch, must not start the next computer's line.
      const line = lineRef.current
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
        const held = sameConnection()
        const answered = decision.kind !== 'unreachable' && held
        const error = answered
          ? new Error(trustSaveMessage(null))
          : unreadError(decision, request, held)
        reportUnreachable(request.item, request, error)
        startNext(line)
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
        if (error instanceof HookTrustUnansweredError) {
          reportUnreachable(request.item, request)
        } else {
          setActionError(trustSaveMessage(error))
        }
        return
      } finally {
        // Saved first, so the next one reads this answer.
        startNext(line)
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
      setArchiveTrustRequest,
      startNext
    ]
  )

  const skipArchiveHook = useCallback(() => {
    // Run once was pressed first; only closing the prompt takes that back.
    const request = archiveTrustRequestRef.current?.checking ? null : takeArchiveTrustRequest()
    if (request) {
      const sameConnection = sameConnectionCheck(request.desktopClient)
      const options = { ...request.waiver, runHooks: false }
      void removeWorktree(request.item, request, options, sameConnection)
      startNext()
    }
  }, [removeWorktree, startNext, takeArchiveTrustRequest])

  const cancelArchiveTrust = useCallback(() => {
    if (takeArchiveTrustRequest()) {
      startNext()
    }
  }, [startNext, takeArchiveTrustRequest])

  // Desktop's Delete Anyway: rerun the trusted hook with an explicit waiver for its failure.
  const deleteDespiteArchiveHookFailure = useCallback(
    async ({ item, desktopClient, script }: WorktreeDeleteFailure) => {
      if (!script) {
        return
      }
      const { hostId, rowClient, force, approvedArchiveHash } = script
      const sameConnection = sameConnectionCheck(desktopClient)
      if (!wasCloudVmLossAccepted(hostId, item) && (await losesCloudVm(rowClient, item))) {
        if (lineRef.current && desktopClient === clientRef.current) {
          const row = { ...item }
          askedAgainRef.current = { row, approvedArchiveHash }
          setActionTarget(item)
          setConfirmDelete(row)
        }
        return
      }
      if (!sameConnection()) {
        reportUnreachable(item, { desktopClient })
        return
      }
      const waiver: DeleteWaiver = { force, allowFailedArchiveHook: true }
      await pressDelete({ item, hostId, rowClient, desktopClient, waiver, approvedArchiveHash })
    },
    [clientRef, pressDelete, reportUnreachable, setActionTarget, setConfirmDelete]
  )

  return {
    ...deleteFailure,
    archiveTrustRequest: onThisDesktop(archiveTrustRequest),
    approveArchiveTrust,
    cancelArchiveTrust,
    cancelArchiveTrustCheck: () => archiveTrustRequestRef.current?.checking && cancelArchiveTrust(),
    deleteDespiteArchiveHookFailure,
    handleDeleteWorktree,
    skipArchiveHook
  }
}
