import { activateAiVaultStructuredSession } from '@/lib/agent-session/open/activate-ai-vault-structured-session'
import { readBots } from '@/lib/bot-catalog-snapshot'
import { workspaceMemberReason } from '@/lib/workspace/ownership/bot-member-limit'
import { runtimeEnvironmentIdOrLocalUnlessTwin } from '@/lib/workspace/ownership/worktree-runtime-owner'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { useAppStore } from '@/store'
import type { TuiAgent } from '#shared/agent-launch/catalog/tui-agent'
import { isBotAgent } from '#shared/bot-types'
import { resolveWorkspaceAgent } from '#shared/bots/work/workspace-agent-resolution'

/** A Member opens an agent as a chat with the bot, never as the owner's own agent. True when it did, or
 *  when they may open none there. */
export function startsAsMemberChat(
  workspaceId: string,
  agent: TuiAgent,
  onError: () => void
): boolean {
  const state = useAppStore.getState()
  if (!workspaceMemberReason(state, workspaceId)) {
    return false
  }
  const bot = resolveWorkspaceAgent(readBots(), workspaceId)?.agent
  const environmentId = runtimeEnvironmentIdOrLocalUnlessTwin(state, workspaceId)
  if (bot && environmentId && isBotAgent(agent)) {
    const target = { kind: 'environment', environmentId } as const
    void callRuntimeRpc(target, 'bots.session.start', { botId: bot.id, agent })
      .then(({ sessionId }) =>
        activateAiVaultStructuredSession(
          { structuredSession: { workspaceId, sessionId } },
          undefined,
          target
        )
      )
      .catch(onError)
  }
  return true
}
