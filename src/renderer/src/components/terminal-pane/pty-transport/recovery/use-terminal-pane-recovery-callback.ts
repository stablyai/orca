import { useRef } from 'react'
import { updateTerminalRemoteRuntimeRecoveryUiState } from '../remote-runtime/recovery/terminal-remote-runtime-recovery-ui-state'
import { withoutSettledPane } from './wsl/wsl-start-waiting-panes'
import type { PtyTransportRecoveryState } from '../pty-transport-types'
import type { TerminalPaneGroups } from '../../controller/terminal-pane-groups'

export function useTerminalPaneRecoveryCallback({
  paneProcess
}: Pick<TerminalPaneGroups, 'paneProcess'>) {
  const { setPtyRecoveryStatesByPaneId, setWslStartWaitingPaneIds } = paneProcess
  const onPtyRecoveryStateRef = useRef(
    (paneId: number, state: PtyTransportRecoveryState | null) => {
      setPtyRecoveryStatesByPaneId((previous) =>
        updateTerminalRemoteRuntimeRecoveryUiState(previous, paneId, state)
      )
      setWslStartWaitingPaneIds((previous) => withoutSettledPane(previous, paneId, state))
    }
  )
  return { onPtyRecoveryStateRef }
}
