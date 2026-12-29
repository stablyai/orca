import type { OrcaRuntimeService } from '../../orca-runtime'

type TerminalCaller = { paneKey?: string | null; terminalHandle?: string | null }

/** Whether Orca knows an agent runs in the calling terminal: Orca launched it there, or its own
 *  hooks reported it. A title proves nothing: a shell can show the typed command, `--agent claude`
 *  included. False when Orca can't tell. */
export async function isAgentTerminal(
  runtime: OrcaRuntimeService,
  { paneKey, terminalHandle }: TerminalCaller
): Promise<boolean> {
  const { records, agents } = runtime.parts
  // A restart gives the pane a new handle; its shell keeps the old one.
  const handle = (paneKey && records.getTerminalHandleForPaneKey(paneKey)) || terminalHandle
  const ptyId =
    handle && (records.getLivePtyForHandle(handle)?.record ?? records.handles.get(handle))?.ptyId
  if (!handle || !ptyId) {
    return false
  }
  // 0: an exit already seen still counts.
  const presence = await agents.checkTerminalAgentPresence(handle, 0)
  if (presence === 'live' || presence === 'exited') {
    return presence === 'live'
  }
  return (
    !!records.ptysById.get(ptyId)?.launchAgent ||
    agents.getFreshExplicitAgentStatusForPty(handle, ptyId) !== null
  )
}
