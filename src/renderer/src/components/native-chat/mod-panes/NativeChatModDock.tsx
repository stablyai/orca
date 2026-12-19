import type { AgentSessionLatestTurn } from '../../../../../shared/agent-session/agent-session-wire'
import type { NativeChatMessage } from '../../../../../shared/native-chat/native-chat-types'
import type { NativeChatSurfaceState } from '../use-native-chat-surface'
import { NativeChatModBand } from './NativeChatModBand'
import { NativeChatModSound } from './theme/sound/NativeChatModSound'

/** What mods add at the chat's foot: the band above the composer, and their theme's sound. */
export function NativeChatModDock({
  session,
  controller,
  prompt,
  surface
}: {
  session: { messages: readonly NativeChatMessage[] }
  controller: { isWorking: boolean; latestTurn?: AgentSessionLatestTurn | null }
  prompt: object | null
  surface: NativeChatSurfaceState
}): React.JSX.Element {
  const { isWorking, latestTurn } = controller
  return (
    <>
      <NativeChatModSound
        messages={session.messages}
        isWorking={isWorking}
        failed={latestTurn?.turn.outcome === 'failure'}
        prompting={prompt !== null}
        active={surface.modPanes?.active === true}
        transcript={surface.rootRef}
      />
      <NativeChatModBand isWorking={isWorking} />
    </>
  )
}
