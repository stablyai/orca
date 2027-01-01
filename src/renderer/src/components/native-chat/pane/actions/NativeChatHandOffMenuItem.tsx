import { AgentSessionContinuationMenuItem } from '@/components/agent-session-continuation/AgentSessionContinuationMenuItem'
import type { NativeChatHandOff } from './use-native-chat-hand-off'

/** A structured chat hands off itself; one bridged from a terminal uses its pane's action. */
export function NativeChatHandOffMenuItem({
  handOff,
  onPaneHandOff
}: {
  handOff: NativeChatHandOff | undefined
  onPaneHandOff: (() => void) | undefined
}): React.JSX.Element | null {
  if (handOff) {
    return handOff.available ? (
      <AgentSessionContinuationMenuItem
        disabled={handOff.preparing || handOff.dialog !== null}
        onSelect={handOff.open}
      />
    ) : null
  }
  return onPaneHandOff ? <AgentSessionContinuationMenuItem onSelect={onPaneHandOff} /> : null
}
