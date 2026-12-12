import { useHostProfile } from '../../host-catalog/use-host-profile'
import { useHostDisplay } from '../../host-descriptors/use-host-display'
import { useWorkspaceClient } from './use-workspace-client'

/** The computer to name when a workspace can't be reached: its server while the paired one is up. */
export function useWorkspaceHostName(hostId: string): string {
  const { workspaceServer, pairedHostState } = useWorkspaceClient(hostId)
  const pairedName = useHostDisplay(useHostProfile(hostId)).title
  return (pairedHostState === 'connected' && workspaceServer?.name?.trim()) || pairedName
}
