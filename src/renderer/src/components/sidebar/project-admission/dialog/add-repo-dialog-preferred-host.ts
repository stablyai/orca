import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '#shared/execution-host/execution-host'
import type { DroppedHostPath } from '@/runtime/hosts/wsl/add-repo-wsl-host-folder-picker'
import type { AddRepoDialogEntryRequest } from './add-repo-dialog-types'

/** The host the dialog opens for; a dropped or refused Windows folder pins this computer over any default. */
export function addRepoDialogPreferredHostId({
  entryRequest,
  droppedHostPath,
  droppedLocalPath,
  projectGroupHostId
}: {
  entryRequest: AddRepoDialogEntryRequest | null
  droppedHostPath: DroppedHostPath | null
  droppedLocalPath: string
  projectGroupHostId: ExecutionHostId | null
}): ExecutionHostId | null {
  return (
    entryRequest?.hostId ??
    droppedHostPath?.hostId ??
    (droppedLocalPath ? LOCAL_EXECUTION_HOST_ID : projectGroupHostId)
  )
}
