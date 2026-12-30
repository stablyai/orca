import { reportOpenedHomeHandoff } from '@/lib/bot-home-open'
import {
  BOTS_GUARDED_HOME_RESET_CAPABILITY,
  BOTS_HOME_HANDOFF_RETRY_CAPABILITY
} from '#shared/bot-runtime-capabilities'
import { translate } from '@/i18n/i18n'
// Renderer RPC targeting and workspace-scoped chat actions backed by the single shared resolver.
import { OWNER_VIEW_ACCOUNT } from '../../../../../shared/workspace/identity/person-workspace-key'
import { OWNER_UNMADE_HOME_ID } from '../../../../../shared/bots/chat-tree/bot-chat-tree-homes'
import { activateAiVaultStructuredSession } from '@/lib/agent-session/open/activate-ai-vault-structured-session'
import { openBotHomeTab, refreshBotHost } from '@/lib/bot-catalog'
import { readBots } from '@/lib/bot-catalog-snapshot'
import { botHostTarget } from '@/lib/bot-hosts'
import { runtimeEnvironmentIdOrLocalUnlessTwin } from '@/lib/workspace/ownership/worktree-runtime-owner'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { runtimeTargetForOwnerEnvironment } from '@/runtime/rpc/targets/runtime-client-target'
import { useAppStore } from '@/store'
import type { Bot } from '../../../../../shared/bot-types'
import { botHomePlaceholderAccount } from '../../../../../shared/bots/chats/bot-home-of'
import {
  resolveWorkspaceAgentForAction,
  type WorkspaceAgentContext
} from '../../../../../shared/bots/work/workspace-agent-resolution'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import type { BotRpcResults } from '#shared/rpc-contract/bots-rpc-results'
import type { BotSessionStartParams } from '../../../../../shared/rpc-contract/bots-params'

export const TEAMMATE_WORKSPACE_ACTION_UNAVAILABLE = 'teammate_workspace_action_unavailable'

export type ResolvedWorkspaceAction = WorkspaceAgentContext & {
  /** RPC target for this workspace; `null` when a teammate workspace has no view environment (fail closed). */
  target: RuntimeClientTarget | null
  /** Target passed to session activation (`undefined` outside teammate views to keep local behavior byte-identical). */
  activationTarget: RuntimeClientTarget | undefined
}

/** Resolves the workspace context and RPC target for an action invoked in `workspaceId`. */
export function resolveWorkspaceAction(
  agent: Bot,
  workspaceId?: string | null
): ResolvedWorkspaceAction {
  const context = resolveWorkspaceAgentForAction(readBots(), agent, workspaceId)
  if (context.isOwnWorkspace) {
    return {
      ...context,
      target: botHostTarget(context.catalogHostId),
      activationTarget: undefined
    }
  }
  const environmentId = runtimeEnvironmentIdOrLocalUnlessTwin(
    useAppStore.getState(),
    context.workspaceId
  )
  const target = environmentId ? runtimeTargetForOwnerEnvironment(environmentId) : null
  return {
    ...context,
    target,
    activationTarget: target ?? undefined
  }
}

function requireTarget(resolved: ResolvedWorkspaceAction): RuntimeClientTarget {
  if (!resolved.target) {
    throw new Error(TEAMMATE_WORKSPACE_ACTION_UNAVAILABLE)
  }
  return resolved.target
}

/** Keeps the workspace's Home Chat, or creates one if it has none that still fits. */
export async function openWorkspaceHomeChat(agent: Bot, workspaceId?: string): Promise<string> {
  const resolved = resolveWorkspaceAction(agent, workspaceId)
  const result = await callRuntimeRpc(requireTarget(resolved), 'bots.chat.open', {
    botId: resolved.agent.id
  })
  await refreshBotHost(resolved.catalogHostId)
  reportOpenedHomeHandoff(result)
  return result.sessionId
}

/** Starts a fresh Home Chat for `workspaceId`, failing closed when a teammate view has no view target. */
export class HomeChatHostUpdateRequired extends Error {}

export async function newWorkspaceHomeChat(
  resolved: ResolvedWorkspaceAction,
  resumeFinalization?: true
) {
  const target = requireTarget(resolved)
  const params = {
    botId: resolved.agent.id,
    expectedHomeSessionId: resolved.homeSessionId,
    resumeFinalization
  }
  const result = await callRuntimeRpc(target, 'bots.chat.reset', params, {
    paramsForStatus: (status) => {
      if (
        target.kind === 'environment' &&
        !status?.capabilities?.includes(
          resumeFinalization
            ? BOTS_HOME_HANDOFF_RETRY_CAPABILITY
            : BOTS_GUARDED_HOME_RESET_CAPABILITY
        )
      ) {
        throw new HomeChatHostUpdateRequired(
          translate(
            'bots.newHomeChat.updateHost',
            'Update Orca on the bot’s host to start a new Home Chat.'
          )
        )
      }
      return params
    }
  })
  await refreshBotHost(resolved.catalogHostId).catch(() => undefined)
  return result
}

/** Starts a side chat in `workspaceId`, failing closed when a teammate view has no view target. */
export async function startWorkspaceAgentSession(
  agent: Bot,
  params: Omit<BotSessionStartParams, 'botId'>,
  workspaceId?: string
): Promise<BotRpcResults['bots.session.start']> {
  const resolved = resolveWorkspaceAction(agent, workspaceId)
  return callRuntimeRpc(requireTarget(resolved), 'bots.session.start', {
    ...params,
    botId: resolved.agent.id
  })
}

/** Opens a Home chat row from the Chats panel in `workspaceId`, never switching away from a teammate view. */
export async function openWorkspaceHomeChatRow(
  agent: Bot,
  chatId: string,
  workspaceId?: string
): Promise<boolean> {
  const resolved = resolveWorkspaceAction(agent, workspaceId)
  if (resolved.isOwnWorkspace) {
    return openBotHomeTab(resolved.agent)
  }
  if (!resolved.target) {
    return false
  }
  // Its Home row, made or not: a teammate's placeholder, or the owner's unmade one on his workspace.
  const isWorkspaceHome =
    chatId === resolved.homeSessionId ||
    (resolved.person !== 'owner' &&
      (botHomePlaceholderAccount(chatId) === resolved.person.accountId ||
        (resolved.person.accountId === OWNER_VIEW_ACCOUNT && chatId === OWNER_UNMADE_HOME_ID)))
  const sessionId = isWorkspaceHome
    ? await openWorkspaceHomeChat(resolved.agent, resolved.workspaceId)
    : chatId
  return activateAiVaultStructuredSession(
    { structuredSession: { workspaceId: resolved.workspaceId, sessionId } },
    undefined,
    resolved.activationTarget
  )
}
