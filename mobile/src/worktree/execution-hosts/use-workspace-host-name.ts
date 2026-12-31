import { useHostName } from '../../host-catalog/use-host-name'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { useWorkspaceClient } from './use-workspace-client'

/** The computer to name when a workspace can't be reached: its server while the paired one is up. */
export function useWorkspaceHostName(hostId: string): string {
  const t = useMobileTranslation()
  const { workspaceServer, pairedHostState } = useWorkspaceClient(hostId)
  const pairedName = useHostName(hostId)
  if (!workspaceServer || pairedHostState !== 'connected') {
    return pairedName
  }
  return workspaceServer.name?.trim() || t('chat.hostOutage.server', 'The server')
}
