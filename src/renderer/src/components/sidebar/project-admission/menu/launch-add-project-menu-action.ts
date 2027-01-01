import {
  LOCAL_EXECUTION_HOST_ID,
  parseExecutionHostId,
  type ExecutionHostId
} from '#shared/execution-host/execution-host'
import type {
  AddProjectMenuAction,
  AddRepoDialogEntryRequest
} from '../dialog/add-repo-dialog-types'

let nextEntryRequestId = 1

export function allocateEntryRequestId(): number {
  return nextEntryRequestId++
}

export async function launchAddProjectMenuAction({
  action,
  hostId,
  onOpenEntryRequest
}: {
  action: AddProjectMenuAction
  hostId: ExecutionHostId | null
  onOpenEntryRequest: (request: AddRepoDialogEntryRequest) => void
}): Promise<void> {
  if (!hostId) {
    return
  }
  if (action === 'clone') {
    onOpenEntryRequest({ id: allocateEntryRequestId(), kind: 'clone', hostId })
    return
  }
  if (action === 'create') {
    onOpenEntryRequest({ id: allocateEntryRequestId(), kind: 'create', hostId })
    return
  }

  if (action === 'server-ssh') {
    onOpenEntryRequest({ id: allocateEntryRequestId(), kind: 'server-ssh', hostId })
    return
  }

  const parsedHost = parseExecutionHostId(hostId)
  if (parsedHost?.kind === 'local') {
    const paths = await window.api.repos.pickFolders()
    if (paths.length === 0) {
      return
    }
    onOpenEntryRequest({
      id: allocateEntryRequestId(),
      kind: 'picked-local-paths',
      paths,
      hostId: LOCAL_EXECUTION_HOST_ID
    })
    return
  }

  if (parsedHost?.kind === 'runtime') {
    onOpenEntryRequest({ id: allocateEntryRequestId(), kind: 'browse-runtime', hostId })
  }
}
