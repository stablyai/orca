import { MobileNativeChatQuickPromptStrip } from './native-chat/composer/quick-prompts/MobileNativeChatQuickPromptStrip'
import type { MobileSessionController } from './use-mobile-session-controller'

export function MobileSessionQuickPrompts({ controller }: { controller: MobileSessionController }) {
  const chat = controller.nativeChatController
  return (
    <MobileNativeChatQuickPromptStrip
      scope={chat.chatComposerScopeKey ?? null}
      client={controller.client}
      hostId={controller.hostId}
      worktreeId={controller.worktreeId}
      repoId={controller.quickCommandsRepoId}
      executionHostId={controller.worktreeHostId}
      supported={controller.quickCommandsSupported === true}
      agent={chat.nativeChatAgent}
      onOpenQuickCommands={controller.handleOpenQuickCommands}
    />
  )
}
