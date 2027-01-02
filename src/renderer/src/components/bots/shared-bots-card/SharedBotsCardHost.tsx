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
import {
  cardKindOf,
  cardSeenElsewhere,
  isOfCard,
  readCardsSeen,
  saveCardSeen
} from './shared-bots-card-seen'

const SharedBotsCard = lazy(() =>
  import('./SharedBotsCard').then((module) => ({ default: module.SharedBotsCard }))
)

/** Shows when one of these bots is opened, above its message box; each card once for all of its bots. */
export function SharedBotsCardHost(): React.JSX.Element | null {
  const [seen, setSeen] = useState(readCardsSeen)
  const bots = useBots(!seen.owner || !seen.member)
  const kind = useRuntimeStatusesViewSelector((statuses) =>
    cardKindOf(bots, (bot) => botHostHas(bot.hostId, BOTS_SHARE_LEVELS_CAPABILITY, statuses))
  )
  const seenElsewhere = cardSeenElsewhere(bots, kind)
  // This device keeps it too, as that bot may be gone later.
  useEffect(() => {
    if (seenElsewhere) {
      saveCardSeen(kind)
      setSeen((saved) => ({ ...saved, [kind]: true }))
    }
  }, [seenElsewhere, kind])
  const workspaceId = useAppStoreKey('activeWorktreeId')
  const hostId = useAppStoreKey('activeWorkspaceExecutionHostId') ?? undefined
  const onPage = useAppStoreKey('activeView', (view) => view === 'terminal')
  const open = useBotForWorkspace(workspaceId, hostId)
  const levels = useBotShareLevels({ hostId: open?.hostId ?? LOCAL_EXECUTION_HOST_ID })
  const ownOpen = open !== null && !open.shareViewer
  const about = open !== null && isOfCard(open, kind) && viewerLevelsNews(open) === 'new'
  // Off, the host takes no mark.
  const sharing = useTeamSharingOffered()
  const due = sharing && !seen[kind] && !seenElsewhere && onPage && about && (levels || !ownOpen)
  if (!useCornerCardTurn('shared-bots', due)) {
    return null
  }
  const close = (): void => {
    saveCardSeen(kind)
    setSeen((saved) => ({ ...saved, [kind]: true }))
    for (const bot of bots) {
      if (isOfCard(bot, kind) && viewerLevelsNews(bot) === 'new') {
        void markBotLevelsSeen(bot).catch((error: unknown) =>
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
