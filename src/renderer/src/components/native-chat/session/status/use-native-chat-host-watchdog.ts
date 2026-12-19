import { useEffect, useRef, useState } from 'react'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { installWindowVisibilityInterval } from '@/lib/window-activity/window-visibility-interval'
import { paneAgentHostTerminal } from '@/lib/agent-session/resume/pane-agent-restart'
import type { ChatAgentWatchdogState } from '../../../../../../shared/native-chat/agent-presence/chat-agent-watchdog-policy'

const READ_MS = 10_000
const READ_WHILE_DOWN_MS = 3_000

/** The host's watchdog verdict for this chat's pane: why its agent left, and whether the host is resuming it. */
export function useNativeChatHostWatchdog(paneKey: string): ChatAgentWatchdogState | null {
  const [state, setState] = useState<ChatAgentWatchdogState | null>(null)
  const down = state !== null && state.phase !== 'running'
  // Reads overlap (a slow one, then the next interval): only a newer read than the last applied one lands.
  const sequence = useRef({ sent: 0, applied: 0 })
  useEffect(() => {
    let disposed = false
    const read = async (): Promise<void> => {
      const id = ++sequence.current.sent
      const host = paneAgentHostTerminal(paneKey)
      try {
        const next = host
          ? (
              await callRuntimeRpc<{ agentStatus: { chatAgent?: ChatAgentWatchdogState } }>(
                { kind: 'environment', environmentId: host.environmentId },
                'terminal.agentStatus',
                { terminal: host.handle },
                { timeoutMs: 5_000, background: true }
              )
            ).agentStatus.chatAgent
          : (
              await callRuntimeRpc<{ chatAgent: ChatAgentWatchdogState | null }>(
                { kind: 'local' },
                'terminal.chatAgentState',
                { paneKey },
                { timeoutMs: 5_000, background: true }
              )
            ).chatAgent
        if (!disposed && id > sequence.current.applied) {
          sequence.current.applied = id
          setState(next ?? null)
        }
      } catch {
        // An older host or a dropped read says nothing; the last verdict stands.
      }
    }
    void read()
    const stop = installWindowVisibilityInterval({
      run: () => void read(),
      intervalMs: down ? READ_WHILE_DOWN_MS : READ_MS,
      slowWhileUnfocused: true
    })
    return () => {
      disposed = true
      stop()
    }
  }, [paneKey, down])
  return state
}
