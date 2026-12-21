import type { MobileAgentMessageOpenContext } from './mobile-agent-message-context'

/** Opens a worker by its Dispatch, as the desktop's Open worker finds it on its host. */
export function dispatchOpener(
  openSender: React.ContextType<typeof MobileAgentMessageOpenContext>,
  dispatchId: string,
  name: string
): (() => void) | null {
  const worker = {
    party: { address: `dispatch:${dispatchId}`, terminalHandle: null, orcaSessionId: null },
    name
  }
  return openSender
    ? () => openSender({ kind: 'agent', senders: [worker], orchestration: null }, worker)
    : null
}
