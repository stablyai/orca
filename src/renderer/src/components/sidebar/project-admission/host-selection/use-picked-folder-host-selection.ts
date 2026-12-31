import { useLatestHandler } from '@/lib/use-latest-handler'
import { useMountedRef } from '@/hooks/useMountedRef'
import type { ExecutionHostId } from '#shared/execution-host/execution-host'
import type { AddRepoDialogEntryRequest } from '../dialog/add-repo-dialog-types'
import type { useAddRepoHostSelection } from './use-add-repo-host-selection'

type HostSelection = ReturnType<typeof useAddRepoHostSelection>

/** The host picker's selection: another host ends a picked-folder request, whose start step stays hidden. */
export function usePickedFolderHostSelection(
  hostSelection: HostSelection,
  hostedRequest: AddRepoDialogEntryRequest | null,
  closeRequest: () => void
): HostSelection {
  const requestId = hostedRequest?.kind === 'picked-local-paths' ? hostedRequest.id : null
  const mounted = useMountedRef()
  const closeIfCurrent = useLatestHandler((id: number) => {
    if (mounted.current && id === requestId) {
      closeRequest()
    }
  })
  if (requestId === null) {
    return hostSelection
  }
  const { requestedHostId, handleSelectAddProjectHost, handleConnectAddProjectHost } = hostSelection
  const closeOnHostChange =
    (chooseHost: (hostId: ExecutionHostId) => Promise<boolean>) =>
    async (hostId: ExecutionHostId): Promise<boolean> => {
      const chosen = await chooseHost(hostId)
      if (chosen && hostId !== requestedHostId) {
        closeIfCurrent(requestId)
      }
      return chosen
    }
  const selectHost = closeOnHostChange(handleSelectAddProjectHost)
  return {
    ...hostSelection,
    // Choosing the current host again must not swap a visible server-path step for the hidden start step.
    handleSelectAddProjectHost: async (hostId) => hostId === requestedHostId || selectHost(hostId),
    handleConnectAddProjectHost: closeOnHostChange(handleConnectAddProjectHost)
  }
}
