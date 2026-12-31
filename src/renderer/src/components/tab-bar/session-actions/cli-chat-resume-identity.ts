import { useAppStore } from '@/store/index'
import { findColorableUnifiedTab } from '@/store/terminals/tabs/presentation/renamable-unified-tab'
import { getSavedTerminalSessionName } from '@/lib/agent-session/history/session-names/terminal-session-names'
import type { RuntimeClientTarget } from '#shared/remote-runtime/host-catalog/runtime-client-target'
import type { CliChatResumeSource } from './cli-chat-resume-source'

export function cliChatResumeTabColor(source: CliChatResumeSource): string | null {
  const { unifiedTabsByWorktree } = useAppStore.getState()
  return findColorableUnifiedTab(unifiedTabsByWorktree, source.tabId)?.color ?? null
}

/** The chat keeps the name the user gave the conversation's terminal tab, unless they renamed it since. */
export async function nameChatAfterCliConversation(
  source: CliChatResumeSource,
  target: RuntimeClientTarget,
  sessionId: string
): Promise<void> {
  const name = getSavedTerminalSessionName(
    source.executionHostId,
    source.agent,
    source.providerSessionId
  )
  if (name) {
    const { nameChatUnlessUserNamed } =
      await import('@/runtime/native-chat/naming/structured-chat-rename')
    await nameChatUnlessUserNamed(target, sessionId, name)
  }
}
