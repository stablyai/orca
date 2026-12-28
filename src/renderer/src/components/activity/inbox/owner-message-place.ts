// Whose workspace a message's id may name: a paired server's workspace that shares its id with this
// computer's never names this computer's message, nor the reverse.
import { isPairedWebClientWindow } from '@/app-shell/chrome/desktop-window-chrome'
import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '#shared/execution-host/execution-host'

/**
 * Whether a workspace id the host's catalog does not own may be looked up unqualified: this computer's SSH
 * workspaces, and a paired web window's servers. A server's id never names this computer's workspace.
 */
export function mayResolveUnownedWorkspace(hostId: ExecutionHostId): boolean {
  return hostId === LOCAL_EXECUTION_HOST_ID || isPairedWebClientWindow()
}
