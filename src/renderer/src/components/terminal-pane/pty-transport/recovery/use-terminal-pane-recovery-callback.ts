import { useRef } from 'react'
import { updateTerminalRemoteRuntimeRecoveryUiState } from '../remote-runtime/recovery/terminal-remote-runtime-recovery-ui-state'
import type { PtyTransportRecoveryState } from '../pty-transport-types'
import type { TerminalPaneGroups } from '../../controller/terminal-pane-groups'

export function useTerminalPaneRecoveryCallback({
  paneProcess
}: Pick<TerminalPaneGroups, 'paneProcess'>) {
  const { setPtyRecoveryStatesByPaneId } = paneProcess
  const onPtyRecoveryStateRef = useRef(
    (paneId: number, state: PtyTransportRecoveryState | null) => {
      setPtyRecoveryStatesByPaneId((previous) =>
        updateTerminalRemoteRuntimeRecoveryUiState(previous, paneId, state)
      )
    }
  )
  return { onPtyRecoveryStateRef }
}
