import type { RuntimeClientTarget } from '#shared/remote-runtime/host-catalog/runtime-client-target'
import { createAgentInterruptInference } from '@/components/terminal-pane/agent-status/input-inference/agent-interrupt-inference'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { useAppStore } from '@/store/index'

const ESC = '\x1b'

/** Presses keys in a pane's agent from outside its view, noting an Escape as the pane would. */
export function createTerminalAgentKeys(
  paneKey: string,
  target: RuntimeClientTarget,
  signal: AbortSignal
): { press: (terminal: string, key: string) => Promise<void>; dispose: () => void } {
  const status = () => useAppStore.getState().agentStatusByPaneKey.get(paneKey)
  const inference = createAgentInterruptInference({
    paneKey,
    getStatusEntry: status,
    inferInterrupt: (request) => window.api.agentStatus.inferInterrupt(request).catch(() => false)
  })
  return {
    press: async (terminal, key) => {
      const before = status() ?? null
      await callRuntimeRpc(target, 'terminal.send', { terminal, text: key }, { signal })
      if (key === ESC) {
        void inference.observeInputIntent('plain-escape', before)
      }
    },
    dispose: () => inference.dispose()
  }
}
