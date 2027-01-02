// Who owns bots that others had before levels, and is also a Member of one, gets the owner's card alone.
import { Suspense, useEffect, useState } from 'react'
import { lazyWithRetry as lazy } from '@/app-shell/startup/lazy-with-retry'
import { botHostHas } from '@/lib/bot-host-status'
import { useBots } from '@/lib/bot-catalog'
import { useBotForWorkspace } from '@/lib/bots/workspaces/bot-workspace'
import { ABOVE_CHAT_COMPOSER } from '@/lib/notifications/chat-composer-clearance'
import { useCornerCardTurn } from '@/lib/notifications/corner-card-turns'
import { useTeamSharingOffered } from '@/runtime/hosts/shared-bot-hosts/shared-bot-host-catalog'
import { appStoreActions } from '@/store/actions'
import { useRuntimeStatusesViewSelector } from '@/store/slices/runtime-status/views/use-runtime-status-view'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { BOTS_SHARE_LEVELS_CAPABILITY } from '#shared/bot-runtime-capabilities'
import { LOCAL_EXECUTION_HOST_ID } from '#shared/execution-host/execution-host'
import { viewerLevelsNews } from '#shared/bots/sharing/bot-team-shares'
import { useBotShareLevels } from '../team-share/BotTeamShareLevels'
import { markBotLevelsSeen } from '../team-share/bot-team-share-rpc'

const SharedBotsCard = lazy(() =>
  import('./SharedBotsCard').then((module) => ({ default: module.SharedBotsCard }))
)

/** Beside the mark on each bot: that computer may be off when the card is closed. */
const SEEN_KEY = 'orca.sharedBotsCardSeen.v1'

/** `member`: seen elsewhere as a Member, which keeps the owner's card for who owns such a bot after all:
 *  their own bots may be listed later. */
type Seen = 'all' | 'member' | null

function readSeen(): Seen {
  try {
    const saved = window.localStorage.getItem(SEEN_KEY)
    return saved === null ? null : saved === 'member' ? 'member' : 'all'
  } catch {
    return null
  }
}

function saveSeen(seen: 'all' | 'member'): void {
  try {
    window.localStorage.setItem(SEEN_KEY, seen)
  } catch {
    // The marks on the bots still keep it away.
  }
}

/** Shows when one of these bots is opened, above its message box; once for all of them. */
export function SharedBotsCardHost(): React.JSX.Element | null {
  const [seen, setSeen] = useState(readSeen)
  const bots = useBots(seen !== 'all')
  const news = bots.map((bot) => ({ bot, own: !bot.shareViewer, news: viewerLevelsNews(bot) }))
  // An older host of theirs can't show its card, so it keeps none of theirs away.
  const owns = useRuntimeStatusesViewSelector((statuses) =>
    news.some(
      (entry) =>
        entry.own &&
        entry.news !== undefined &&
        botHostHas(entry.bot.hostId, BOTS_SHARE_LEVELS_CAPABILITY, statuses)
    )
  )
  // Closed on another device: this one keeps it, as that bot may be gone later.
  const seenElsewhere = news.some((entry) => entry.own === owns && entry.news === 'seen')
  useEffect(() => {
    if (seenElsewhere) {
      const as = owns ? 'all' : 'member'
      saveSeen(as)
      setSeen(as)
    }
  }, [seenElsewhere, owns])
  const workspaceId = useAppStoreKey('activeWorktreeId')
  const hostId = useAppStoreKey('activeWorkspaceExecutionHostId') ?? undefined
  const onPage = useAppStoreKey('activeView', (view) => view === 'terminal')
  const open = useBotForWorkspace(workspaceId, hostId)
  const levels = useBotShareLevels({ hostId: open?.hostId ?? LOCAL_EXECUTION_HOST_ID })
  const ownOpen = open !== null && !open.shareViewer
  const about = open !== null && ownOpen === owns && viewerLevelsNews(open) === 'new'
  // Off, the host takes no mark.
  const sharing = useTeamSharingOffered()
  const due =
    sharing &&
    (owns ? seen !== 'all' : seen === null) &&
    !seenElsewhere &&
    onPage &&
    about &&
    (levels || !ownOpen)
  if (!useCornerCardTurn('shared-bots', due)) {
    return null
  }
  const close = (): void => {
    saveSeen('all')
    setSeen('all')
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
      <div style={{ marginBottom: ABOVE_CHAT_COMPOSER }}>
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
