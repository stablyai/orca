import { useMemo } from 'react'
import { runtimeTargetEnvironmentId } from '@/runtime/rpc/targets/runtime-client-target'
import type { Bot } from '../../../../../shared/bot-types'
import type { BotItem } from '../../../../../shared/bots/items/bot-items'
import { useBotItemViewFileContext } from './bot-item-link-context'
import { useBotItemCommentAttachments } from './use-bot-item-comment-attachments'
import type { BotItemPendingCommentAttachSession } from './use-bot-item-pending-comments'

/** Where a comment's files upload for a bot on another host; null when it can't take any. */
export function useBotItemAttachSession(
  bot: Bot,
  item: BotItem
): BotItemPendingCommentAttachSession | null {
  const runtimeContext = useBotItemViewFileContext(bot)?.runtimeContext
  const attachTo = useMemo(() => {
    const worktreeId = runtimeContext?.worktreeId
    return worktreeId
      ? { worktreeId, runtimeEnvironmentId: runtimeTargetEnvironmentId(runtimeContext.target) }
      : null
  }, [runtimeContext])
  const { session } = useBotItemCommentAttachments(bot, item, attachTo)
  return session && { ...session, worktreeId: attachTo?.worktreeId }
}
