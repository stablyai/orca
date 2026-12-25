import type { DispatchContextRow } from '../../db/orchestration-records'
import type { DispatchLookupStore } from '../../db/dispatch-context/dispatch-lookup'
import type { RemoteAttachmentAuthorityStore } from '../../legacy-remote/remote-dispatch-attachment-authority'
import type { RemoteAttachmentStopStore } from '../../legacy-remote/remote-dispatch-attachment-stop'
import { isEquivalentPaneKey } from '../../db/pane-key-match'

type DispatchMailboxTerminal = {
  handle: string
  paneKeys: readonly string[]
}

type DispatchMailboxLookup = {
  dispatchLookup: Pick<DispatchLookupStore, 'getActiveDispatchMailboxOwners'>
}

/** Active Dispatches assigned to this terminal whose pane is still this terminal. */
export function liveDispatchMailboxes(
  db: DispatchMailboxLookup,
  terminal: DispatchMailboxTerminal
): DispatchContextRow[] {
  const seen = new Set<string>()
  const found: DispatchContextRow[] = []
  const paneKeys = terminal.paneKeys.length > 0 ? terminal.paneKeys : [undefined]
  for (const paneKey of paneKeys) {
    for (const dispatch of db.dispatchLookup.getActiveDispatchMailboxOwners(
      terminal.handle,
      paneKey
    )) {
      if (
        seen.has(dispatch.id) ||
        !terminalOwnsDispatchPane(terminal, dispatch.assignee_pane_key)
      ) {
        continue
      }
      seen.add(dispatch.id)
      found.push(dispatch)
    }
  }
  return found
}

type RemoteDispatchMailboxLookup = {
  remoteStops: Pick<RemoteAttachmentStopStore, 'findActiveRemoteAttachmentForPane'>
  remoteAuthority: Pick<RemoteAttachmentAuthorityStore, 'isRemoteAttachmentProcessCurrent'>
}

/** Dispatches of another Orca attached to this terminal's process; they have no local Dispatch row. */
export function liveRemoteDispatchMailboxes(
  db: RemoteDispatchMailboxLookup,
  terminal: DispatchMailboxTerminal,
  processOf: (handle: string) => string | null
): string[] {
  const processIncarnation = processOf(terminal.handle)
  return terminal.paneKeys.flatMap((paneKey) => {
    const dispatchId = db.remoteStops.findActiveRemoteAttachmentForPane(paneKey)?.dispatch_id
    return dispatchId !== undefined &&
      db.remoteAuthority.isRemoteAttachmentProcessCurrent({
        dispatchId,
        paneKey,
        processIncarnation
      })
      ? [`dispatch:${dispatchId}`]
      : []
  })
}

function terminalOwnsDispatchPane(
  terminal: DispatchMailboxTerminal,
  assigneePaneKey: string | null
): boolean {
  if (assigneePaneKey === null) {
    return true
  }
  return terminal.paneKeys.some((paneKey) => isEquivalentPaneKey(assigneePaneKey, paneKey))
}
