// The one-time card about levels: for the owner of bots that others had before them, and for a Member
// who had one. Who is both gets the owner's alone.
import { Suspense, useEffect, useState } from 'react'
import { lazyWithRetry as lazy } from '@/app-shell/startup/lazy-with-retry'
import { useBots } from '@/lib/bot-catalog'
import { useBotForWorkspace } from '@/lib/bots/workspaces/bot-workspace'
import { CHAT_COMPOSER_TOP_VAR } from '@/lib/notifications/chat-composer-clearance'
import { useCornerCardTurn } from '@/lib/notifications/corner-card-turns'
import { NOTIFICATION_CARD_STACK_BOTTOM } from '@/lib/notifications/notification-card-stack-height'
import { appStoreActions } from '@/store/actions'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import type { Bot } from '#shared/bot-types'
import { LOCAL_EXECUTION_HOST_ID } from '#shared/execution-host/execution-host'
import { botLevelsNews } from '#shared/bots/sharing/bot-team-shares'
import { useBotShareLevels } from '../team-share/BotTeamShareLevels'
import { markBotLevelsSeen } from '../team-share/bot-team-share-rpc'

const SharedBotsCard = lazy(() =>
  import('./SharedBotsCard').then((module) => ({ default: module.SharedBotsCard }))
)

/** Beside the mark on each bot: that computer may be off when the card is closed. */
const SEEN_KEY = 'orca.sharedBotsCardSeen.v1'

function readSeen(): boolean {
  try {
    return window.localStorage.getItem(SEEN_KEY) !== null
  } catch {
    return false
  }
}

function saveSeen(): void {
  try {
    window.localStorage.setItem(SEEN_KEY, '1')
  } catch {
    // The marks on the bots still keep it away.
  }
}

/** What this person knows of levels by one bot: as its owner, or as somebody it is shared with. */
const newsOf = (bot: Bot) =>
  bot.shareViewer ? bot.shareViewer.levelsNews : botLevelsNews(bot.shares)

/** Shows when one of these bots is opened, above its message box; once for all of them. */
export function SharedBotsCardHost(): React.JSX.Element | null {
  const [seen, setSeen] = useState(readSeen)
  const bots = useBots(!seen)
  const news = bots.map((bot) => ({ bot, own: !bot.shareViewer, news: newsOf(bot) }))
  const owns = news.some((entry) => entry.own && entry.news)
  // Closed on another device: this one keeps it, as that bot may be gone later.
  const seenElsewhere = news.some((entry) => entry.own === owns && entry.news === 'seen')
  useEffect(() => {
    if (seenElsewhere) {
      saveSeen()
    }
  }, [seenElsewhere])
  const workspaceId = useAppStoreKey('activeWorktreeId')
  const hostId = useAppStoreKey('activeWorkspaceExecutionHostId') ?? undefined
  const onPage = useAppStoreKey('activeView', (view) => view === 'terminal')
  const open = useBotForWorkspace(workspaceId, hostId)
  const levels = useBotShareLevels({ hostId: open?.hostId ?? LOCAL_EXECUTION_HOST_ID })
  const ownOpen = open !== null && !open.shareViewer
  const about = open !== null && ownOpen === owns && newsOf(open) === 'new'
  const due = !seen && !seenElsewhere && onPage && about && (levels || !ownOpen)
  if (!useCornerCardTurn('shared-bots', due)) {
    return null
  }
  const close = (): void => {
    saveSeen()
    setSeen(true)
    for (const entry of news) {
      if (entry.news === 'new') {
        void markBotLevelsSeen(entry.bot).catch((error: unknown) =>
          console.warn('[bots] could not save that the card about levels was seen', error)
        )
      }
    }
  }
  return (
    <Suspense fallback={null}>
      <div
        style={{
          marginBottom: `max(0px, calc(var(${CHAT_COMPOSER_TOP_VAR}, 0px) + 0.5rem - ${NOTIFICATION_CARD_STACK_BOTTOM}))`
        }}
      >
        <SharedBotsCard
          onDismiss={close}
          onChoose={
            ownOpen
              ? () => {
                  appStoreActions.setRightSidebarTab('bot-people')
                  appStoreActions.setRightSidebarOpen(true)
                  close()
                }
              : undefined
          }
        />
      </div>
    </Suspense>
  )
}
