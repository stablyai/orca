// A teammate's chats on a shared agent's host run in the background there (no host tab), so one is
// opened the way History opens a chat: the host reveals it for this window alone.
import {
  dialSharedBotHostNow,
  sharedBotHostOf
} from '@/runtime/hosts/shared-bot-hosts/shared-bot-host-catalog'
import type { ExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import { botHostTarget } from '../../bot-hosts'
import { runWithInternalChatOpenIntent } from './chat-open-intent'
import {
  openDesktopStructuredSessionInteraction,
  openExistingStructuredSession
} from './open-existing-structured-session'
import { revealStructuredSession } from './structured-session-restore'

/** Opens a shared bot's chat and resolves whether it actually activated (false for other hosts). */
export async function openSharedBotChat(
  bot: { hostId: ExecutionHostId },
  worktreeId: string,
  sessionId: string,
  options?: { current?: () => boolean; internalIntent?: boolean; onSuperseded?: () => void }
): Promise<boolean> {
  if (!sharedBotHostOf(bot.hostId)) {
    return false
  }
  dialSharedBotHostNow(bot.hostId)
  const run = () =>
    openDesktopStructuredSessionInteraction(
      { kind: 'history', structuredSession: { workspaceId: worktreeId, sessionId } },
      { target: botHostTarget(bot.hostId), present: () => {} }
    )
  const result = await (options?.internalIntent ? runWithInternalChatOpenIntent(run) : run())
  if (result.kind === 'superseded' || options?.current?.() === false) {
    options?.onSuperseded?.()
    return false
  }
  return result.kind === 'opened'
}

/** False for any other host's chat, which its host's own activation reveals. `activate: false` only
 *  adds the tab to this window's list, leaving its selected tab as it is here and on the host. */
export function revealSharedBotChat(
  bot: { hostId: ExecutionHostId },
  worktreeId: string,
  sessionId: string,
  { activate = true }: { activate?: boolean } = {}
): boolean {
  if (!sharedBotHostOf(bot.hostId)) {
    return false
  }
  const target = botHostTarget(bot.hostId)
  const opened = activate
    ? openExistingStructuredSession(
        { workspaceId: worktreeId, sessionId },
        { target, present: () => {} }
      )
    : revealStructuredSession({ worktreeId, sessionId, target })
  void opened.catch((error: unknown) => console.error('Failed to open the shared chat:', error))
  return true
}
