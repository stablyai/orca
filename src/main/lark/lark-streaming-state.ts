// Per-app live streaming state (cards or fallback), reported to the host's state listeners.
import type { ConnectorLarkStreamingState } from '../../shared/connector-bot-lark-contract'

export function createLarkStreamingStates(onChanged: () => void): {
  states: Map<string, ConnectorLarkStreamingState>
  changed: (appId: string, state: ConnectorLarkStreamingState | null) => void
  clear: (appId: string) => void
} {
  const states = new Map<string, ConnectorLarkStreamingState>()
  return {
    states,
    changed: (appId, state) => {
      if (state) {
        states.set(appId, state)
      } else {
        states.delete(appId)
      }
      onChanged()
    },
    clear: (appId) => {
      if (states.delete(appId)) {
        onChanged()
      }
    }
  }
}
