import { readBots, readBotsEnabled } from '@/lib/bot-catalog'
import { botRefKey, type BotRef } from '@/lib/bot-hosts'
import { findBotByWorkspace } from '@/lib/bots/workspaces/bot-workspace'
import type { ExecutionHostId } from '#shared/execution-host/execution-host'
import { recordNativeChatRecentChat } from '../../native-chat/native-chat-recent-mentions'

function resolveDefaultBot(workspaceId: string | null, hostId: ExecutionHostId): BotRef | null {
  return readBotsEnabled() ? findBotByWorkspace(readBots(), workspaceId, hostId) : null
}

/** Records a direct human message sent to a bot for `@` picker Recent ranking. */
export function recordBotChatInteraction(bot: BotRef, at?: number): void {
  recordNativeChatRecentChat(botRefKey(bot), at)
}

/** Records a bot-chat interaction once a human composer send is admitted; skips system continuations and refusals. */
export function recordBotChatSendOnAdmission({
  worktreeId,
  hostId,
  sent,
  isSystemContinuation = false,
  resolveBot = resolveDefaultBot,
  now = Date.now
}: {
  worktreeId: string | undefined
  hostId: ExecutionHostId
  sent: boolean | 'queued' | Promise<boolean>
  isSystemContinuation?: boolean
  resolveBot?: (workspaceId: string | null, hostId: ExecutionHostId) => BotRef | null
  now?: () => number
}): void {
  if (isSystemContinuation || !worktreeId) {
    return
  }
  const recordIfBot = (ok: boolean | 'queued'): void => {
    if (ok === false) {
      return
    }
    const bot = resolveBot(worktreeId, hostId)
    if (bot) {
      recordBotChatInteraction(bot, now())
    }
  }
  if (sent instanceof Promise) {
    void sent.then(recordIfBot, () => {})
  } else {
    recordIfBot(sent)
  }
}

/** Wraps a bot-item pending-comment send so comments, quick replies, and hover-card answers record recency once accepted. */
export function wrapBotItemPendingCommentSend<Args extends readonly unknown[], Result>(
  send: (...args: Args) => Result,
  getBot: () => BotRef,
  options?: {
    isAccepted?: (result: Result) => boolean
    now?: () => number
  }
): (...args: Args) => Result {
  return (...args) => {
    const result = send(...args)
    const accepted = options?.isAccepted ? options.isAccepted(result) : result !== false
    if (accepted) {
      recordBotChatInteraction(getBot(), options?.now?.())
    }
    return result
  }
}
