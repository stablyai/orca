import type { Bot } from '../../../shared/bot-types'
import { structuredAgentSessionTabId } from '../../../shared/agent-session/view/structured-agent-session-projection'
import { folderWorkspaceKey } from '../../../shared/workspace/identity/workspace-scope'
import { appendNativeChatDraftCache } from '@/components/native-chat/drafts/native-chat-draft-views'
import { requestNativeChatComposerFocus } from '@/components/native-chat/composer/focus/native-chat-composer-focus-intent'
import { structuredAgentSessionDraftScopeKey } from '@/components/native-chat/drafts/native-chat-draft-scope'
import { runtimeTargetEnvironmentId } from '@/runtime/rpc/targets/runtime-client-target'
import { useAppStore } from '@/store'
import { cancelPendingBotThreadOpen } from './agent-session/open/bot-thread-open-lifecycle'
import { revealSharedBotChat } from './agent-session/open/shared-bot-chat-open'
import {
  activateStructuredAgentSessionById,
  activateStructuredAgentSessionTabOnOwner
} from './agent-session/structured-agent-session-tab-activation'
import { readHostBots } from './bot-catalog-snapshot'
import { refreshBotHost } from './bot-host-refresh'
import { botHostTarget, callBotRpc, type BotRef } from './bot-hosts'
import { rememberSharedBotOpen, type BotHomeOpenOptions } from './shared-bot-pending-open'
import { isSharedBotPlaceholder } from './shared-bot-placeholder'
import { activateAndRevealFolderWorkspace } from './workspace/activation/worktree-activation'
import { isFromOwnerRouting, routeBotHomeTabToOwner } from './workspace/ownership/route-bot-open'

type BotRpcOptions = Parameters<typeof callBotRpc>[3]

/** Keeps the bot's Chat, its Home tab, or creates one if it has none that still fits. */
export async function openBotChat(bot: BotRef, rpc?: BotRpcOptions): Promise<string> {
  const { sessionId } = await callBotRpc<{ sessionId: string }>(
    bot,
    'bots.chat.open',
    { botId: bot.id },
    rpc
  )
  await refreshBotHost(bot.hostId)
  return sessionId
}

/** False when the home is not in the catalog (or not reachable) yet. */
export const openBotHome = (bot: Bot): boolean =>
  activateAndRevealFolderWorkspace(bot.folderWorkspaceId, {
    executionHostId: bot.hostId,
    // Bots are not rows of the workspace list, so there is nothing there to reveal.
    revealInSidebar: false,
    // Its surface is this account's Home chat, which BotHomeChat opens on the page: never a seeded terminal.
    providesInitialSurface: true,
    ...(isFromOwnerRouting() ? { fromOwnerRouting: true } : {})
  }) !== false

/**
 * The bot's page on its Home tab, whatever tab was last open there. False when its home can't open yet.
 * `draft` is added to Home's unsent message, never sent, and its composer takes focus.
 */
export async function openBotHomeTab(bot: Bot, options?: BotHomeOpenOptions): Promise<boolean> {
  // A shared agent its host hasn't listed yet has no home to open: it opens once listed.
  if (isSharedBotPlaceholder(bot)) {
    return rememberSharedBotOpen(bot, (listed, current) =>
      openBotHomeTab(listed, { ...options, current })
    )
  }
  cancelPendingBotThreadOpen()
  const readChatSessionId = (): Promise<string | null> =>
    openBotChat(bot, options?.rpc).catch((error: unknown) => {
      if (options?.rpc) {
        throw error
      }
      console.error('Failed to open the bot chat:', error)
      return null
    })
  const routed = await routeBotHomeTabToOwner(bot, readChatSessionId, options?.current, {
    draft: options?.draft
  })
  if (routed !== null) {
    return routed
  }
  // Home exists before the page opens, so the page lands on it rather than on a new terminal. The
  // host decides whose: a shared agent's opens this account's own Home there.
  const chatSessionId = await readChatSessionId()
  // The home must be in the catalog before it can open.
  await useAppStore.getState().fetchFolderWorkspaces({
    runtimeEnvironmentId: runtimeTargetEnvironmentId(botHostTarget(bot.hostId))
  })
  if (options?.current?.() === false || !openBotHome(bot)) {
    return false
  }
  if (chatSessionId) {
    const worktreeId = folderWorkspaceKey(bot.folderWorkspaceId)
    // An open Home switches here; one not in this window yet opens when the host's activation
    // arrives, which a shared agent's host sends to this window alone.
    if (
      !revealSharedBotChat(bot, worktreeId, chatSessionId) &&
      !activateStructuredAgentSessionById({ worktreeId, sessionId: chatSessionId })
    ) {
      activateStructuredAgentSessionTabOnOwner(worktreeId, chatSessionId)
    }
    if (options?.draft) {
      appendNativeChatDraftCache(structuredAgentSessionDraftScopeKey(chatSessionId), options.draft)
      // The draft lands once, here: the cache reaches a mounted composer and seeds one that mounts
      // later. The focus request after the activation only puts the caret after it, adding nothing.
      requestNativeChatComposerFocus(structuredAgentSessionTabId(chatSessionId), {
        revealDraft: true
      })
    }
  }
  return true
}

/** Reads the host's list first when nothing has loaded it yet. False for no such bot. */
export async function openBotHomeTabById(ref: BotRef): Promise<boolean> {
  const find = (): Bot | undefined => readHostBots(ref.hostId).find((bot) => bot.id === ref.id)
  if (!find()) {
    await refreshBotHost(ref.hostId)
  }
  const bot = find()
  return bot ? openBotHomeTab(bot) : false
}
