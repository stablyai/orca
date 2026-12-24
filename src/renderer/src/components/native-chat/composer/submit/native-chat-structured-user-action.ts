import { emitNativeChatMessageSent } from '@/components/native-chat/telemetry/native-chat-telemetry'
import { useAppStore } from '@/store'
import { noteWorktreeAgentActivity } from '@/store/slices/worktrees/session/worktree-agent-activity'
import type { AgentType } from '../../../../../../shared/agent-status/contracts/agent-status-types'
import type { NativeChatStructuredComposerTransport } from './native-chat-structured-composer-transport'

// User admission owns reveal; draft consumption belongs only to draft submission.
export function completeNativeChatStructuredUserAction(
  agent: AgentType,
  transport: NativeChatStructuredComposerTransport,
  reveal: (() => void) | undefined
): void {
  emitNativeChatMessageSent({ agent, runtime: transport.runtime })
  if (transport.worktreeId) {
    noteWorktreeAgentActivity(useAppStore.getState(), transport.worktreeId)
    // A bump holds the active workspace's place; a sent message is deliberate work and may move it.
    useAppStore.setState((s) => ({ sortEpoch: s.sortEpoch + 1 }))
  }
  reveal?.()
}
