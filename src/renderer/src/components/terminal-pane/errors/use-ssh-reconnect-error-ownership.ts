import { useEffect } from 'react'
import { stripSshReconnectOwnedErrorLines } from './terminal-error-display'
import { mapPaneTerminalErrors } from './terminal-error-accumulation'
import type { TerminalPaneGroups } from '../controller/terminal-pane-groups'

export function useSshReconnectErrorOwnership({
  sshReconnect,
  errors
}: Pick<TerminalPaneGroups, 'sshReconnect' | 'errors'>) {
  const { sshReconnectOwnsTerminalErrors } = sshReconnect
  const { setTerminalError, setTerminalErrorsByPaneId } = errors
  // SSH reconnect owns its errors even while hidden; clear only those lines after recovery.
  useEffect(() => {
    if (!sshReconnectOwnsTerminalErrors) {
      return
    }
    setTerminalError((current) =>
      current === null ? null : stripSshReconnectOwnedErrorLines(current)
    )
    setTerminalErrorsByPaneId((current) =>
      mapPaneTerminalErrors(current, stripSshReconnectOwnedErrorLines)
    )
  }, [sshReconnectOwnsTerminalErrors, setTerminalError, setTerminalErrorsByPaneId])
}
