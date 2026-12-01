import { useAppStore } from '@/store/index'
import { parseExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import { WorkspaceAgentForkDialog } from './TerminalAgentSessionForkDialog'

export default function SidebarAgentSessionForkDialog() {
  const data = useAppStore((state) => state.modalData)
  if (typeof data.worktreeId !== 'string') {
    return null
  }
  const host = typeof data.hostId === 'string' ? parseExecutionHostId(data.hostId) : null
  return (
    <WorkspaceAgentForkDialog
      source={{ worktreeId: data.worktreeId, hostId: host?.id }}
      onClose={() => {
        const state = useAppStore.getState()
        if (state.activeModal === 'agent-session-fork' && state.modalData === data) {
          state.closeModal()
        }
      }}
    />
  )
}
