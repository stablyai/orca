import { useCallback, useEffect, useState } from 'react'
import * as z from 'zod'
import {
  ARCHIVE_HOOK_CHANGED_REMOVAL_ERROR,
  ARCHIVE_HOOK_UNCONFIRMED_STOP_ERROR,
  ARCHIVE_HOOK_UNREADABLE_REMOVAL_ERROR
} from '#shared/worktree/removal/archive-hook-removal-gate'
import { translate } from '../../i18n/mobile-i18n'
import { lostWriteText } from '../../query/offline-refusal'
import { isMobileMethodUnavailableError } from '../../transport/rpc/mobile-method-unavailable'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import { useOptionalRpcClientContext } from '../../transport/connection/rpc-client-context-contract'
import type { Worktree } from '../../worktree/workspace-list/workspace-list-types'
import type { HostScreenState } from '../use-host-screen-state'
import type { WorktreeKeptCertainty } from './worktree-remove-request'

// The end says why a script stopped; it may print megabytes before that.
const lastPart = (text: string) => text.trim().slice(-1000)
// A computer that sends neither field sends its whole message, which is then shown.
const scriptFailureSchema = z.object({
  outcome: z.enum(['exited', 'unverifiable']).optional().catch(undefined),
  output: z.string().transform(lastPart).optional().catch(undefined)
})

export type WorktreeDeleteFailure = {
  id: string
  /** Opened later than this, it offers no Delete; 0 if another failure was open or in line. */
  deleteUntil: number
  desktopClient: RpcClient
  item: Worktree
  /** Its archive script stopped the delete, so Delete can go on despite it. */
  script?: z.infer<typeof scriptFailureSchema> & {
    hostId: string
    rowClient: RpcClient
    /** False when the confirm named no changes: the computer then keeps any it finds. */
    force: boolean
    /** The script content approved for this delete, so Delete Anyway doesn't ask again. */
    approvedArchiveHash?: string
  }
  /** The computer's Orca is too old for this delete from a phone; shown as the shared update toast. */
  hostUpdate: boolean
  /** The host answered by keeping the workspace, which is not a failed delete. */
  kept: boolean
  message: string
}

type DeleteFailureCause = Error | { code?: string; message: string } | undefined

/** The host's archive script refusal, in the app's language. */
function refusalText(message: string): string {
  if (message.startsWith(ARCHIVE_HOOK_UNCONFIRMED_STOP_ERROR)) {
    return (
      translate(
        'hostScreen.worktreeDelete.archiveTimeoutKept',
        'The archive script timed out and Orca could not confirm that it stopped, so the workspace was kept. Check for running processes, then try again.'
      ) + message.slice(ARCHIVE_HOOK_UNCONFIRMED_STOP_ERROR.length)
    )
  }
  if (message.startsWith(ARCHIVE_HOOK_UNREADABLE_REMOVAL_ERROR)) {
    return (
      translate(
        'hostScreen.worktreeDelete.archiveUnreadable',
        "Archive script didn't run: orca.yaml can't be read. The workspace was kept. Fix the file, or delete again to delete without the script."
      ) + message.slice(ARCHIVE_HOOK_UNREADABLE_REMOVAL_ERROR.length)
    )
  }
  return message.startsWith(ARCHIVE_HOOK_CHANGED_REMOVAL_ERROR)
    ? translate(
        'hostScreen.worktreeDelete.archiveScriptChanged',
        "Archive script didn't run: orca.yaml changed after you approved it. The workspace was kept. Delete it again to review the new script."
      ) + message.slice(ARCHIVE_HOOK_CHANGED_REMOVAL_ERROR.length)
    : message
}

/** Why a delete left the row in place, or that the host is too old for this delete from a phone. */
function deleteFailureReason(
  cause: DeleteFailureCause
): { hostUpdate: boolean; message: string } | null {
  if (cause === undefined) {
    return null
  }
  const code = cause instanceof Error ? undefined : cause.code
  return isMobileMethodUnavailableError(code, cause.message)
    ? { hostUpdate: true, message: '' }
    : { hostUpdate: false, message: refusalText(cause.message) }
}

function keptMessage(kept: WorktreeKeptCertainty): string {
  return kept === 'unconfirmed'
    ? translate(
        'hostScreen.worktreeDelete.keptUnconfirmed',
        "Couldn't check with Git, so Orca kept the workspace."
      )
    : translate(
        'hostScreen.worktreeDelete.keptListed',
        'Git lists a checkout at this path, so Orca kept the workspace.'
      )
}

let lastId = 0
// Each computer's newest message, known before a redraw.
const newestIds = new WeakMap<object, string>()
export const isNewest = (it: WorktreeDeleteFailure) => newestIds.get(it.desktopClient) === it.id

/** Why deletes stopped, oldest first: each held until dismissed, since a refreshed list proves nothing about why. */
export function useWorktreeDeleteFailure(
  client: RpcClient | null,
  { clientRef, setActionError }: Pick<HostScreenState, 'clientRef' | 'setActionError'>
) {
  const [failures, setFailures] = useState<readonly WorktreeDeleteFailure[]>([])
  const add = useCallback((failure: Omit<WorktreeDeleteFailure, 'id' | 'deleteUntil'>) => {
    // An update notice names no workspace, so one closes all for its server.
    const id = failure.hostUpdate ? `update ${failure.item.hostId}` : String(++lastId)
    const inASecond = Date.now() + 1000
    if (!failure.hostUpdate) {
      newestIds.set(failure.desktopClient, id)
    }
    const ahead = (it: WorktreeDeleteFailure) =>
      !it.hostUpdate && it.desktopClient === failure.desktopClient
    setFailures((all) => [...all, { id, deleteUntil: all.some(ahead) ? 0 : inASecond, ...failure }])
  }, [])
  const reportDeleteFailure = useCallback(
    (desktopClient: RpcClient, item: Worktree, cause: DeleteFailureCause) => {
      // It proves nothing: the host may have deleted it, so its listing decides and no failure is claimed.
      const lost = lostWriteText(cause)
      if (lost !== null) {
        if (desktopClient === clientRef.current) {
          setActionError(lost)
        }
        return
      }
      const reason = deleteFailureReason(cause)
      if (reason !== null) {
        add({ desktopClient, item, kept: false, ...reason })
      }
    },
    [add, clientRef, setActionError]
  )
  const reportScriptFailure = useCallback(
    (
      clients: { hostId: string; rowClient: RpcClient; desktopClient: RpcClient },
      item: Worktree,
      { message, data }: { message: string; data?: unknown },
      force: boolean,
      approvedArchiveHash?: string
    ) => {
      const { hostId, rowClient, desktopClient } = clients
      const told = scriptFailureSchema.safeParse(data).data
      const script = { ...told, hostId, rowClient, force, approvedArchiveHash }
      // A known outcome has its own words, so its long message isn't kept.
      const kept = script.outcome ? '' : message.slice(0, 1000)
      add({ desktopClient, item, hostUpdate: false, kept: false, message: kept, script })
    },
    [add]
  )
  const reportWorktreeKept = useCallback(
    (desktopClient: RpcClient, item: Worktree, kept: WorktreeKeptCertainty) =>
      add({
        desktopClient,
        item,
        hostUpdate: false,
        kept: true,
        message: keptMessage(kept)
      }),
    [add]
  )
  const dismissDeleteFailure = useCallback(
    ({ id, desktopClient }: WorktreeDeleteFailure) =>
      setFailures((all) => all.filter((it) => it.id !== id || it.desktopClient !== desktopClient)),
    []
  )
  const connections = useOptionalRpcClientContext()
  // A replaced connection never comes back, so its failures go, late ones too; a hidden computer's stay.
  useEffect(() => {
    if (connections && failures.length > 0) {
      const open = new Set(connections.getAllClients().map((entry) => entry.client))
      const isOpen = ({ desktopClient }: WorktreeDeleteFailure) => open.has(desktopClient)
      setFailures((all) => (all.every(isOpen) ? all : all.filter(isOpen)))
    }
  }, [client, connections, failures])
  const here = failures.filter((failure) => failure.desktopClient === client)
  return {
    // Shown only on the desktop it happened on: hidden after a host switch, back on return.
    deleteFailure: here.find(({ hostUpdate }) => !hostUpdate) ?? null,
    hostUpdateFailure: here.find(({ hostUpdate }) => hostUpdate) ?? null,
    reportDeleteFailure,
    reportScriptFailure,
    reportWorktreeKept,
    dismissDeleteFailure
  }
}
