// The runtime's own chats, bots and workers, as the conversation seam reaches them.
import type { AgentChildWorkRecord } from '../../shared/agent-status/child-work/agent-status-child-work'
import { isLiveChildWork } from '../../shared/agent-status/child-work/agent-status-child-work-liveness'
import { ORCA_ORCHESTRATION_WAIT_COMMAND } from '../../shared/cli/orca-cli-invocations'
import { agentHookServer } from '../agent-hooks/server/agent-hook-server'
import { runtimeBotConversations } from '../bots/bot-conversations'
import { isOrcaWorkerStartTool } from '../claude/background-tasks/claude-background-task-row-writer'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import { chatPaneKey, runtimeChatHost } from './external-conversation-chat'
import type { ExternalConversationHost } from './external-conversation-host'

/** Live top-level Claude background commands and subagents, excluding monitors and worker commands. */
export function countClaudeBackgroundTasks(records: readonly AgentChildWorkRecord[]): number {
  return records.filter(
    (child) =>
      child.provider === 'claude' &&
      child.membership === 'live' &&
      isLiveChildWork(child) &&
      child.residency === 'background' &&
      child.parentChildWorkId === undefined &&
      (child.kind === 'agent' ||
        (child.kind === 'command' &&
          child.operation?.input !== ORCA_ORCHESTRATION_WAIT_COMMAND &&
          !isOrcaWorkerStartTool('Bash', { command: child.operation?.input ?? child.description })))
  ).length
}

export function runtimeConversationHost(runtime: OrcaRuntimeService): ExternalConversationHost {
  return {
    chat: runtimeChatHost(runtime),
    bots: runtimeBotConversations(runtime),
    // Only workers a turn its thread woke started show there; others stay in Orca.
    workers: {
      read: async (sessionIds) => {
        const { readConnectorWorkerActivity } =
          await import('../runtime/rpc/methods/orchestration/worker/connector-worker-activity')
        return readConnectorWorkerActivity(runtime, sessionIds)
      },
      readTasks: (sessionIds) =>
        new Map(
          sessionIds.map((id) => [
            id,
            countClaudeBackgroundTasks(
              agentHookServer.getStructuredChildWorkForPane(chatPaneKey(id))
            )
          ])
        )
    }
  }
}
