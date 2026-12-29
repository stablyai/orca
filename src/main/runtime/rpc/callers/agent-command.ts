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
  if (!handle) {
    return false
  }
  const dispatches = runtime.parts.orchestration.getExistingOrchestrationDb()?.dispatchLookup
  return (
    !!dispatches?.getActiveDispatchForTerminal(handle, caller.paneKey) ||
    runtime.parts.agents.isTerminalRunningAgent(handle)
  )
}

export async function isAgentTerminal(
  runtime: OrcaRuntimeService,
  caller: TerminalCaller
): Promise<boolean> {
  const handle = currentHandleOf(runtime, caller)
  return !!handle && (await runtime.parts.agents.isTerminalRunningAgent(handle))
}

/** A restart gives the pane a new handle; its shell keeps the old one. */
function currentHandleOf(
  runtime: OrcaRuntimeService,
  { paneKey, terminalHandle }: TerminalCaller
): string | null | undefined {
  return (paneKey && runtime.parts.records.getTerminalHandleForPaneKey(paneKey)) || terminalHandle
}
