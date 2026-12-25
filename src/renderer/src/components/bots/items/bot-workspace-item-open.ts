import type { Bot } from '#shared/bot-types'
import type { BotItem } from '#shared/bots/items/bot-items'
import { LOCAL_EXECUTION_HOST_ID } from '#shared/execution-host/execution-host'
import type { BotOpenRequest } from '#shared/window-ownership/bot-open-request'
import { folderWorkspaceKey } from '#shared/workspace/identity/workspace-scope'
import { botNeedsYouItemsLastRead } from '@/components/activity/inbox/use-bot-needs-you-items'
import {
  openBotItemWithChat,
  withBotItemOpenIntent
} from '@/components/bots/items/bot-item-chat-open'
import { openBotItem, openBotItemNumber } from '@/components/bots/items/bot-item-open'
import { seedBotItemView } from '@/components/bots/items/use-bot-item-view'
import { botItemLastRead, showBotItem } from '@/components/bots/items/use-bot-items'
import { openBotFromSidebar } from '@/components/bots/sidebar/rows/BotRow'
import { openBotHome } from '@/lib/bot-catalog'
import { fetchBotHomeFolders, sayBotItemNotOpened } from '@/lib/bot-link-open'
import { beginLinkOpenRequest } from '@/lib/links/link-open-request'
import { waitForWorkspaceSessionReady } from '@/lib/workspace/activation/worktree-agent-activation-gate'
import { receiveReviewOpen } from '@/lib/workspace/ownership/review-bot-open'
import { routeBotOpen, runFromOwnerRouting } from '@/lib/workspace/ownership/route-bot-open'
import { useAppStore } from '@/store'

export function openBotItemFromActivity(bot: Bot, item: BotItem): void {
  const current = beginLinkOpenRequest()
  if (!routeBotOpen(bot, { kind: 'item', uid: item.uid })) {
    openBotFromSidebar(bot, () => openBotItemWithChat(bot, item.uid, item, current), current)
  }
}

/** Notifications and cross-window opens carry just a uid. Reuse a cold read in the item pane. */
export async function openRoutedBotItem(
  request: BotOpenRequest,
  uid: string,
  resolveBot: () => Promise<Bot | null>,
  order?: number
): Promise<void> {
  const latest = beginLinkOpenRequest(order)
  const open = async (signal?: AbortSignal) => {
    // A superseded Review still needs a reply on its channel.
    if (!latest() || signal?.aborted) {
      return false
    }
    // Startup restores the selected workspace. Watch for user input until hydration finishes.
    const input = new AbortController()
    const cancel = () => input.abort()
    window.addEventListener('pointerdown', cancel, { capture: true, signal: input.signal })
    window.addEventListener('keydown', cancel, { capture: true, signal: input.signal })
    try {
      if (
        !(await waitForWorkspaceSessionReady()) ||
        input.signal.aborted ||
        !latest() ||
        signal?.aborted
      ) {
        return false
      }
    } finally {
      input.abort()
    }
    return withBotItemOpenIntent(async (wanted) => {
      const stale = () => !latest() || signal?.aborted || !wanted()
      const bot = await resolveBot()
      const home = request.homeWorkspaceKey
      if (!bot || stale() || folderWorkspaceKey(bot.folderWorkspaceId) !== home) {
        return false
      }
      if (
        bot.hostId !== LOCAL_EXECUTION_HOST_ID &&
        !useAppStore.getState().getKnownWorktreeById(home, bot.hostId)
      ) {
        await fetchBotHomeFolders(bot).catch(() => {})
        if (stale()) {
          return false
        }
      }
      // Match local folder Review: queue its UID immediately, even when the item isn't cached.
      if (request.reviewId) {
        if (!runFromOwnerRouting(() => openBotHome(bot))) {
          return false
        }
        runFromOwnerRouting(() => openBotItem(bot, uid))
        return true
      }
      const cached =
        botItemLastRead(bot, uid) ?? botNeedsYouItemsLastRead(bot)?.find((item) => item.uid === uid)
      const shown = cached
        ? undefined
        : await showBotItem(bot, uid, { newest: true }).catch(() => undefined)
      if (stale() || !runFromOwnerRouting(() => openBotHome(bot))) {
        return false
      }
      if (shown) {
        seedBotItemView(bot, shown)
      }
      runFromOwnerRouting(() => openBotItemWithChat(bot, uid, cached ?? shown?.item, latest))
      return true
    })
  }
  if (request.reviewId) {
    return receiveReviewOpen(request.reviewId, open)
  }
  await open()
}

export async function openRoutedBotItemNumber(bot: Bot, number: number): Promise<void> {
  const outcome = await openBotItemNumber({ bot, group: false }, number, openBotHome, {
    always: bot,
    fromOwnerRouting: true
  })
  if (outcome !== 'opened' && outcome !== 'cancelled') {
    sayBotItemNotOpened(outcome, bot.hostId)
  }
}
