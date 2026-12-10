import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { getRemoteAgentToolHookRelay } from '../../runtime/rpc/methods/client-events/remote-agent-tool-hook-relay'
import { setRemoteAgentToolCallSink } from '../tool-events/agent-tool-plugin-hooks'

export function installOrcadRemoteToolHookRelay(runtime: OrcaRuntimeService): () => void {
  const relay = getRemoteAgentToolHookRelay(runtime)
  return setRemoteAgentToolCallSink({
    wants: () => relay.wants(),
    emit: (event) =>
      relay.emit({
        phase: event.phase,
        payload: {
          ...event.payload,
          terminalId: runtime.getTerminalHandleForPaneKey(event.paneKey) ?? undefined
        }
      })
  })
}
