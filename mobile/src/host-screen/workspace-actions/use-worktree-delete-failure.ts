import { useCallback, useState } from 'react'
import { translate } from '../../i18n/mobile-i18n'
import { lostWriteText } from '../../query/offline-refusal'
import { isMobileMethodUnavailableError } from '../../transport/rpc/mobile-method-unavailable'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import type { Worktree } from '../../worktree/workspace-list/workspace-list-types'
import type { HostScreenState } from '../use-host-screen-state'
import type { WorktreeKeptCertainty } from './worktree-remove-request'

export type WorktreeDeleteFailure = {
  desktopClient: RpcClient
  item: Worktree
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
  if (cause === undefined) {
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

/** Desktop's failure toast for a delete: held until dismissed, since a refreshed list proves nothing about why. */
export function useWorktreeDeleteFailure(
  client: RpcClient | null,
  { clientRef, setActionError }: Pick<HostScreenState, 'clientRef' | 'setActionError'>
) {
  const [failure, setFailure] = useState<WorktreeDeleteFailure | null>(null)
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
        setFailure({ desktopClient, item, kept: false, ...reason })
      }
    },
    [clientRef, setActionError]
  )
  const reportWorktreeKept = useCallback(
    (desktopClient: RpcClient, item: Worktree, kept: WorktreeKeptCertainty) =>
      setFailure({
        desktopClient,
        item,
        hostUpdate: false,
        kept: true,
        message: keptMessage(kept)
      }),
    []
  )
  const dismissDeleteFailure = useCallback(() => setFailure(null), [])
  return {
    // It belongs to the desktop it happened on; after a host switch it is gone.
    deleteFailure: failure && failure.desktopClient === client ? failure : null,
    reportDeleteFailure,
    reportWorktreeKept,
    dismissDeleteFailure
  }
}
