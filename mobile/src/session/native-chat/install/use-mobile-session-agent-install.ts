import { openExternalLink } from '../../../platform/external-links/external-link'
import type { MobileSessionActiveContentController } from '../../mobile-session-active-content-controller'
import { resolveMobileNativeChatSessionId } from '../conversation/mobile-native-chat-eligibility'
import { nativeChatTerminalRunner } from '../native-chat-terminal-runner'
import { useMobileAgentInstall, type MobileAgentInstall } from './use-mobile-agent-install'

/** The shown chat's missing agent; a pick for the next message counts before the chat's own. */
export function useMobileSessionAgentInstall(
  controller: MobileSessionActiveContentController
): MobileAgentInstall | null {
  const chat = controller.nativeChat.nativeChatController
  return useMobileAgentInstall({
    client: controller.connection.client,
    worktreeId: controller.route.worktreeId,
    agent: chat.nativeChatPickedTargetSelection?.agent ?? chat.nativeChatAgent,
    chatAgent: chat.nativeChatAgent,
    sessionId: resolveMobileNativeChatSessionId(controller.selection.activeSessionTab),
    shown: chat.showNativeChat && chat.nativeChatStructured,
    tabs: controller.tabState.sessionTabs,
    runInTerminal: nativeChatTerminalRunner(controller),
    openWebsite: openExternalLink,
    onError: controller.feedback.showToast
  })
}
