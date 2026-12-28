import { useCallback, useEffect, useState } from 'react'
import * as z from 'zod'
import { translate } from '../../i18n/mobile-i18n'
import { isMobileMethodUnavailableError } from '../../transport/rpc/mobile-method-unavailable'
import { isRpcDeliveryUnknown } from '../../transport/rpc/rpc-delivery-ambiguity'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import { useOptionalRpcClientContext } from '../../transport/connection/rpc-client-context-contract'
import type { Worktree } from '../../worktree/workspace-list/workspace-list-types'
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
    rowClient: RpcClient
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

/** Why a delete left the row in place, or that the host is too old for this delete from a phone. */
function deleteFailureReason(
  cause: DeleteFailureCause
): { hostUpdate: boolean; message: string } | null {
  // A lost reply proves nothing: the host may have deleted it, so its listing decides.
  if (cause === undefined || isRpcDeliveryUnknown(cause)) {
    return null
  }
  const code = cause instanceof Error ? undefined : cause.code
  return isMobileMethodUnavailableError(code, cause.message)
    ? { hostUpdate: true, message: '' }
    : { hostUpdate: false, message: cause.message }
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
// Each computer's newest message, known before a redraw; an update notice counts only for its own row.
const newestIds = new WeakMap<object, string>()
export const isNewest = (it: WorktreeDeleteFailure) => newestIds.get(it.desktopClient) === it.id

/** Why deletes stopped, oldest first: each held until dismissed, since a refreshed list proves nothing about why. */
export function useWorktreeDeleteFailure(client: RpcClient | null) {
  const [failures, setFailures] = useState<readonly WorktreeDeleteFailure[]>([])
  const add = useCallback((failure: Omit<WorktreeDeleteFailure, 'id' | 'deleteUntil'>) => {
    // An update notice names no workspace, so one closes all for its server.
    const id = failure.hostUpdate ? `update ${failure.item.hostId}` : String(++lastId)
    const inASecond = Date.now() + 1000
    newestIds.set(failure.hostUpdate ? failure.item : failure.desktopClient, id)
    const ahead = (it: WorktreeDeleteFailure) =>
      !it.hostUpdate && it.desktopClient === failure.desktopClient
    setFailures((all) => [...all, { id, deleteUntil: all.some(ahead) ? 0 : inASecond, ...failure }])
  }, [])
  const reportDeleteFailure = useCallback(
    (desktopClient: RpcClient, item: Worktree, cause: DeleteFailureCause) => {
      const reason = deleteFailureReason(cause)
      if (reason !== null) {
        add({ desktopClient, item, kept: false, ...reason })
      }
    },
    [add]
  )
  const reportScriptFailure = useCallback(
    (
      { rowClient, desktopClient }: { rowClient: RpcClient; desktopClient: RpcClient },
      item: Worktree,
      { message, data }: { message: string; data?: unknown },
      approvedArchiveHash?: string
    ) => {
      const script = { ...scriptFailureSchema.safeParse(data).data, rowClient, approvedArchiveHash }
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
