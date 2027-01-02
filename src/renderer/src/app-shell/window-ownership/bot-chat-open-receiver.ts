import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import { openBotChatTab } from '@/components/bots/chats/bot-session-open'
import { cancelItemChatFollow } from '@/components/bots/items/opening/bot-item-beside-chat-open'
import {
  beginBotItemQuestionOpen,
  isCurrentBotItemQuestionOpen,
  retireFailedQuestionReplacement
} from '@/components/bots/items/opening/bot-item-question-chat-target'
import { requestNativeChatComposerFocus } from '@/lib/text-input/focus/native-chat-composer-focus-intent'
import { structuredAgentSessionDraftScopeKey } from '@/store/native-chat/drafts/native-chat-draft-scope'
import { appendNativeChatDraftCache } from '@/store/native-chat/drafts/native-chat-draft-views'
import { targetBotLinkItem } from '@/lib/agent-session/open/bot-link-item-target'
import { cancelPendingBotThreadOpen } from '@/lib/agent-session/open/bot-thread-open-lifecycle'
import { watchChatOpenIntent } from '@/lib/agent-session/open/chat-open-intent'
import {
  beginLinkOpenRequest,
  supersedeOpenRecovery,
  takeLinkOpenOrder
} from '@/lib/links/link-open-request'
import { waitForWorkspaceSessionReady } from '@/lib/workspace/activation/worktree-agent-activation-gate'
import { runFromOwnerRouting } from '@/lib/workspace/ownership/route-bot-open'
import {
  hasWindowOwnershipSnapshotHydrated,
  waitForInitialOwnershipSync
} from '@/lib/workspace/ownership/window-ownership-client'
import { structuredAgentSessionTabId } from '#shared/agent-session/view/structured-agent-session-projection'
import type { Bot } from '#shared/bot-types'
import type {
  BotOpenQuestion,
  BotOpenRequest,
  BotOpenTarget
} from '#shared/window-ownership/bot-open-request'
import { folderWorkspaceKey } from '#shared/workspace/identity/workspace-scope'

let latestQuestionOrder = 0
let latestRoutedOrder = 0
let latestBackgroundOrder = 0

/** Every routed open that takes the screen, so a question still waiting yields to a newer one. */
export function noteRoutedBotOpen({ target }: BotOpenRequest, order = 0): void {
  if (target.kind === 'item') {
    supersedeOpenRecovery()
  }
  if (target.kind === 'web' && target.background) {
    latestBackgroundOrder = Math.max(latestBackgroundOrder, order)
  } else {
    latestRoutedOrder = Math.max(latestRoutedOrder, order)
  }
}

/** True for a routed open that arrived before the newest routed question, so must not cover it. */
export function isBehindRoutedQuestion(order: number | undefined): boolean {
  return order !== undefined && order < latestQuestionOrder
}

/** Opens a chat for another window. Behind a newer question it only keeps the draft it carries. */
export async function openRoutedBotChat(
  bot: Bot,
  target: Extract<BotOpenTarget, { kind: 'chat' }>,
  order: number | undefined
): Promise<void> {
  if (!isBehindRoutedQuestion(order)) {
    if (target.itemId) {
      targetBotLinkItem(target.sessionId, target.itemId)
    }
    await runFromOwnerRouting(() => openBotChatTab(bot, target.sessionId))
  }
  if (!target.draft) {
    return
  }
  appendNativeChatDraftCache(structuredAgentSessionDraftScopeKey(target.sessionId), target.draft)
  if (!isBehindRoutedQuestion(order)) {
    requestNativeChatComposerFocus(structuredAgentSessionTabId(target.sessionId), {
      revealDraft: true
    })
  }
}

/** Jump to a question another window asked this one, the chat's owner, to show. */
export async function openRoutedBotQuestion(
  request: BotOpenRequest,
  sessionId: string,
  question: BotOpenQuestion,
  resolveBot: () => Promise<Bot | null>,
  order = takeLinkOpenOrder(),
  hasNewerInput?: () => boolean
): Promise<void> {
  const isLatestLink = beginLinkOpenRequest(order)
  if (!isLatestLink()) {
    return
  }
  latestQuestionOrder = order
  cancelPendingBotThreadOpen()
  cancelItemChatFollow()
  // Taken before any wait, so a newer click in this window wins.
  const requestId = beginBotItemQuestionOpen()
  const wanted = (): boolean =>
    order >= latestRoutedOrder && isCurrentBotItemQuestionOpen(requestId)
  const current = (): boolean => isLatestLink() && wanted() && !hasNewerInput?.()
  // A background link takes over without the user having moved on, so that loss is said too.
  const missing = (): void => {
    if (!hasNewerInput?.() && wanted() && (isLatestLink() || order < latestBackgroundOrder)) {
      toast.info(translate('nativeChat.linkedMessageMissing', "Couldn't find that message."))
    }
  }
  try {
    if (question.expired || !(await waitForWorkspaceSessionReady())) {
      return missing()
    }
    if (!hasWindowOwnershipSnapshotHydrated()) {
      await waitForInitialOwnershipSync()
    }
    if (!current()) {
      return missing()
    }
    const watch = watchChatOpenIntent()
    const intent = {
      ...watch,
      moved: () => !!hasNewerInput?.() || watch.moved(),
      linkOpened: () => !!hasNewerInput?.() || watch.linkOpened()
    }
    try {
      const bot = await resolveBot()
      if (!current()) {
        return missing()
      }
      if (intent.moved()) {
        return
      }
      if (!bot || folderWorkspaceKey(bot.folderWorkspaceId) !== request.homeWorkspaceKey) {
        return missing()
      }
      await runFromOwnerRouting(() =>
        openBotChatTab(bot, sessionId, intent, undefined, {
          itemUid: question.itemUid,
          questionId: question.questionId,
          requestId
        })
      )
    } finally {
      intent.stop()
    }
  } catch {
    missing()
  } finally {
    retireFailedQuestionReplacement(requestId)
  }
}
