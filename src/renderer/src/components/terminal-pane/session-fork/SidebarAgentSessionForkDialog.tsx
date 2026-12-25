import { parseExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import { WorkspaceAgentForkDialog } from './TerminalAgentSessionForkDialog'

export default function SidebarAgentSessionForkDialog({
  request,
  onStart,
  onClose
}: {
  request: Record<string, unknown>
  onStart: () => void
  onClose: () => void
}) {
  if (typeof request.worktreeId !== 'string') {
    return null
  }
  const host = typeof request.hostId === 'string' ? parseExecutionHostId(request.hostId) : null
  return (
    <WorkspaceAgentForkDialog
      source={{ worktreeId: request.worktreeId, hostId: host?.id }}
      onStart={onStart}
      onClose={onClose}
    />
  )
}
