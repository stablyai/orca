import { activateAndRevealFolderWorkspaceWithOutcome } from '@/lib/workspace/activation/worktree-activation'
import { isFromOwnerRouting } from '@/lib/workspace/ownership/route-bot-open'
import { botTarget, type BotOnHost } from '@/lib/bot-hosts'
import type { ChatOpenIntent } from '@/lib/agent-session/open/chat-open-intent'
import { runtimeTargetEnvironmentId } from '@/runtime/rpc/targets/runtime-client-target'
import { useAppStore } from '@/store'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../shared/execution-host/execution-host'
import type { Bot } from '../../../../shared/bot-types'

type BotHome = Pick<Bot, 'folderWorkspaceId'> & BotOnHost

function admitHome(bot: BotHome): ReturnType<typeof activateAndRevealFolderWorkspaceWithOutcome> {
  return activateAndRevealFolderWorkspaceWithOutcome(bot.folderWorkspaceId, {
    executionHostId: bot.hostId,
    // Bots are not rows of the workspace list, so there is nothing there to reveal.
    revealInSidebar: false,
    ...(isFromOwnerRouting() ? { fromOwnerRouting: true } : {})
  })
}

/** A server bot's chat tabs reach this window only through its home's workspace stream, so the
 *  home opens here first, as a Slack link's does. This computer's bots publish their tabs directly.
 *  `notified`: the refusal already told the user why (a blocked folder path). `stale`: the user
 *  moved to another workspace since asking, so the window stays where they put it. */
export async function admitServerBotHome(
  bot: BotHome,
  intent: ChatOpenIntent
): Promise<'opened' | 'refused' | 'notified' | 'stale'> {
  if (intent.moved()) {
    return 'stale'
  }
  if (bot.hostId === LOCAL_EXECUTION_HOST_ID) {
    return 'opened'
  }
  let outcome = admitHome(bot)
  if ('refused' in outcome && outcome.refused.reason === 'workspace-missing') {
    // The home must be in the catalog before it can open; a failed read leaves it refused.
    try {
      await useAppStore
        .getState()
        .fetchFolderWorkspaces({ runtimeEnvironmentId: runtimeTargetEnvironmentId(botTarget(bot)) })
    } catch {
      /* Reported below as a home that did not open, with Retry. */
    }
    if (intent.moved()) {
      return 'stale'
    }
    outcome = admitHome(bot)
  }
  return 'opened' in outcome ? 'opened' : outcome.refused.failureNotified ? 'notified' : 'refused'
}
