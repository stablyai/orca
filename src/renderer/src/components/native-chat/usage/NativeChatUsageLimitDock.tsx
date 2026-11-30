import type { NativeChatMessage } from '../../../../../shared/native-chat/native-chat-types'
import {
  NativeChatDockJoinedCardHost,
  type NativeChatSignInDockView
} from '../pane/dock/NativeChatDockJoinedCardHost'
import type { NativeChatDockJoinTarget } from '../pane/dock/native-chat-dock-joined-card'
import type { UsageLimitDockFocusController } from './native-chat-usage-limit-dock-focus'

/** Wrapper preserving the PR 2 `NativeChatUsageLimitDock` API atop the unified joined-card host. */
export function NativeChatUsageLimitDock({
  messages,
  agentName,
  joinTo,
  scopeKey = 'default',
  isVisible = true,
  rootRef,
  focusController,
  signInDock = null,
  children
}: {
  messages: readonly NativeChatMessage[]
  agentName?: string
  joinTo: NativeChatDockJoinTarget
  scopeKey?: string
  isVisible?: boolean
  rootRef?: React.RefObject<HTMLDivElement | null>
  focusController?: UsageLimitDockFocusController
  signInDock?: NativeChatSignInDockView | null
  children: React.ReactNode
}): React.JSX.Element {
  return (
    <NativeChatDockJoinedCardHost
      messages={messages}
      agentName={agentName}
      joinTo={joinTo}
      scopeKey={scopeKey}
      isVisible={isVisible}
      rootRef={rootRef}
      focusController={focusController}
      signInDock={signInDock}
    >
      {children}
    </NativeChatDockJoinedCardHost>
  )
}
