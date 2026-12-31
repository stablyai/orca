import type { OrcaRuntimeService } from '../../orca-runtime'
import type { RpcContext } from '../core'

type TerminalCaller = { paneKey?: string | null; terminalHandle?: string | null }

/** Windows only: whether an agent Orca knows sent this command. False when Orca can't tell, as
 *  for a person at a terminal, who may start a stopped WSL distro. */
export async function isAgentCommand(context: RpcContext): Promise<boolean> {
  const caller = context.orchestrationCompatibilityEvidence
  if (process.platform !== 'win32' || !caller) {
    return false
  }
  if (caller.agentSessionId) {
    return true
  }
  const { runtime } = context
  const handle = currentHandleOf(runtime, caller)
  const dispatches = runtime.parts.orchestration.getExistingOrchestrationDb()?.dispatchLookup
  return (
    (!!handle && !!dispatches?.getActiveDispatchForTerminal(handle, caller.paneKey)) ||
    isAgentTerminal(runtime, caller)
  )
}

/** Whether Orca knows an agent runs in the calling terminal: Orca launched it there, or its own
 *  hooks reported it. A title proves nothing: a shell can show the typed command, `--agent claude`
 *  included. False when Orca can't tell. */
export async function isAgentTerminal(
  runtime: OrcaRuntimeService,
  caller: TerminalCaller
): Promise<boolean> {
  const { records, agents } = runtime.parts
  const handle = currentHandleOf(runtime, caller)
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

/** A restart gives the pane a new handle; its shell keeps the old one. */
function currentHandleOf(
  runtime: OrcaRuntimeService,
  { paneKey, terminalHandle }: TerminalCaller
): string | null | undefined {
  return (paneKey && runtime.parts.records.getTerminalHandleForPaneKey(paneKey)) || terminalHandle
}
