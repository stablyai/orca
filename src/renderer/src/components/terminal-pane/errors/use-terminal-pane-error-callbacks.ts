import { useCallback, useRef } from 'react'
import { isTerminalSessionStateSaveFailure } from '../../../../../shared/workspace-session/terminal-session-state-save-failure'
import { AGENT_LAUNCH_PANE_REFUSED_CODE } from '../../../../../shared/agent-launch/contracts/agent-launch-pane-verdict'
import { appendPaneTerminalError, clearPaneTerminalError } from './terminal-error-accumulation'
import {
  stripSshReconnectOwnedErrorLines,
  type TerminalPaneErrorOptions
} from './terminal-error-display'
import type { TerminalPaneFoundation } from '../controller/use-terminal-pane-foundation'
import {
  recordRefusedClaudeLaunchStartup,
  refusedClaudeLaunchStartupsFor
} from '../refused-claude-launch-recovery'
import { reloadWslDistrosAfterMissingRefusal } from '@/runtime/hosts/wsl/wsl-distro-unregistered'

export function useTerminalPaneErrorCallbacks({
  managerRef,
  paneTransportsRef,
  setSessionStateSaveFailureMessage,
  setTerminalError,
  setTerminalErrorsByPaneId,
  sshReconnectOwnsTerminalErrorsRef
}: Pick<
  TerminalPaneFoundation,
  | 'managerRef'
  | 'paneTransportsRef'
  | 'setSessionStateSaveFailureMessage'
  | 'setTerminalError'
  | 'setTerminalErrorsByPaneId'
  | 'sshReconnectOwnsTerminalErrorsRef'
>) {
  const onPtyErrorRef = useRef(
    (paneId: number, message: string, options?: TerminalPaneErrorOptions) => {
      recordRefusedClaudeLaunchStartup(
        refusedClaudeLaunchStartupsFor(paneTransportsRef),
        paneId,
        message,
        options?.startup
      )
      if (message.includes(AGENT_LAUNCH_PANE_REFUSED_CODE)) {
        // A launch pane's verdict reached the tab typed; its notice shows it, not an error.
        return
      }
      void reloadWslDistrosAfterMissingRefusal(message)
      if (isTerminalSessionStateSaveFailure(message)) {
        setTerminalError(null)
        setTerminalErrorsByPaneId({})
        setSessionStateSaveFailureMessage(message)
        return
      }
      const visibleMessage = sshReconnectOwnsTerminalErrorsRef.current
        ? stripSshReconnectOwnedErrorLines(message, options?.code)
        : message
      if (visibleMessage !== null) {
        setTerminalErrorsByPaneId((current) =>
          appendPaneTerminalError(current, paneId, visibleMessage, options)
        )
      }
    }
  )
  const onPtyErrorClearedRef = useRef((paneId: number, message?: string) => {
    setTerminalErrorsByPaneId((current) => clearPaneTerminalError(current, paneId, message))
  })
  const dismissTerminalError = useCallback(() => {
    const paneId = managerRef.current?.getActivePane()?.id ?? null
    setTerminalError(null)
    if (paneId !== null) {
      setTerminalErrorsByPaneId((current) => clearPaneTerminalError(current, paneId))
      paneTransportsRef.current.get(paneId)?.notifyErrorSurfaceDismissed?.()
    }
  }, [managerRef, paneTransportsRef, setTerminalError, setTerminalErrorsByPaneId])
  return { onPtyErrorRef, onPtyErrorClearedRef, dismissTerminalError }
}
