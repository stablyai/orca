import type { TuiAgent } from '../../../../src/shared/agent-launch/catalog/tui-agent'
import { isTuiAgent } from '../../../../src/shared/agent-launch/catalog/tui-agent-config'
import {
  buildChatForkRecap,
  type ChatForkRecapScope
} from '../../../../src/shared/agent-session/conversation-context/chat-fork-recap'
import { AI_VAULT_CHAT_FORK_EXPORT_CAPABILITY } from '../../../../src/shared/ai-vault/resume/ai-vault-resume-preparation'
import type { ExecutionHostId } from '../../../../src/shared/execution-host/execution-host'
import { mobileSubagentForkAvailable } from '../mobile-structured-chat-worktree-fork'
import type { MobileNativeChatFork } from '../native-chat/history/mobile-native-chat-fork-contract'
import type { MobileSessionGroups } from '../mobile-session-groups'
import type { MobileChatForkSheetSource } from './MobileChatForkSheet'

/** The session fields the Fork sheet reads. */
export type ChatForkSheetController = Pick<
  MobileSessionGroups,
  'route' | 'connection' | 'selection' | 'feedback' | 'nativeChat'
>

/** What the open chat can fork as; null when its agent can't fork. */
export function chatForkSheetSource(
  controller: ChatForkSheetController,
  fork: MobileNativeChatFork,
  executionHost: ExecutionHostId | undefined
): MobileChatForkSheetSource | null {
  const chat = controller.nativeChat.nativeChatController
  const agent = chat.nativeChatAgent
  if (!agent || !isTuiAgent(agent)) {
    return null
  }
  const capabilities = controller.connection.hostCapabilities
  const terminal = controller.selection.activeSessionTab?.type === 'terminal'
  return {
    hostId: controller.route.hostId,
    worktreeId: controller.route.worktreeId,
    client: controller.connection.client,
    capabilities,
    agent,
    surface: terminal ? 'terminal' : 'chat',
    usageLimited: chat.nativeChatUsageLimit !== null,
    // A workspace routed to another server exports from there; this phone can't reach it directly.
    canExport:
      !executionHost &&
      agent === 'claude' &&
      capabilities?.includes(AI_VAULT_CHAT_FORK_EXPORT_CAPABILITY) === true,
    canCopy: fork.copyOffered(),
    canNewWorktree: fork.worktreeForkOffered(),
    canSubagent: !terminal && mobileSubagentForkAvailable(capabilities),
    ...(controller.selection.activeSessionTab?.title
      ? { label: controller.selection.activeSessionTab.title }
      : {})
  }
}

/** The open chat's recap up to a fork point, read from its transcript as it is now. */
export function chatForkRecapOf(
  controller: ChatForkSheetController,
  agent: TuiAgent
): (scope: ChatForkRecapScope, throughItemId: string) => string | null {
  return (scope, throughItemId) => {
    const session = controller.nativeChat.nativeChatController.nativeChatSession
    return buildChatForkRecap({
      messages: session.messages,
      earlierUnloaded: session.hasMore || session.olderPages === 'unavailable',
      throughItemId,
      scope,
      sourceAgent: agent,
      sourceTitle: controller.selection.activeSessionTab?.title || undefined
    })
  }
}
