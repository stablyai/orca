import React, { Suspense, useEffect, useId } from 'react'
import { Bell } from 'lucide-react'
import { useTranslate } from '@/i18n/use-translate'
import { lazyWithRetry } from '@/app-shell/startup/lazy-with-retry'
import { RecoverableRenderErrorBoundary } from '@/components/error-boundaries/RecoverableRenderErrorBoundary'
import {
  setActivityInboxLoudBotKeys,
  useActivityInboxAttention,
  useShownOwnerMessage
} from '@/components/activity/inbox/use-activity-inbox-dot'
import { useHasOwnerMessages } from '@/lib/owner-messages/owner-messages'
import { preloadActivityInbox } from '@/components/sidebar/sidebar-activity-body'
import {
  APP_RAIL_ICON_SIZE,
  APP_RAIL_ICON_STROKE_WIDTH,
  AppRailButton,
  RailItem
} from './AppRailButton'

// Loaded only once an unread mark exists, so the rail pays nothing for it otherwise. Optional: a failed load
// costs a stale dot, never a window reload.
const ActivityInboxUnreadMarkPruner = lazyWithRetry(
  () => import('@/components/activity/inbox/ActivityInboxUnreadMarkPruner'),
  { reloadKey: 'activity-unread-mark-pruner', canRecover: () => false }
)
// Loaded only while a bot has news on a host with a hidden chat.
const ActivityInboxHiddenItemsCheck = lazyWithRetry(
  () => import('@/components/activity/inbox/ActivityInboxHiddenItemsCheck'),
  { reloadKey: 'activity-hidden-items-check', canRecover: () => false }
)
const renderNothing = (): null => null

// Without the check every checked bot's news lights the dot: a stale dot, never a lost one.
function CheckedBotsLoud({ botKeys }: { botKeys: string }): null {
  useEffect(() => {
    setActivityInboxLoudBotKeys(botKeys)
    return () => setActivityInboxLoudBotKeys('')
  }, [botKeys])
  return null
}

/** Activity's rail button, right under Workspaces: a bell, with the unread dot when the inbox has something. */
export function ActivityRailButton({
  active,
  expanded,
  controls,
  tabStop,
  onClick
}: {
  active: boolean
  expanded: boolean | undefined
  controls: string | undefined
  tabStop: boolean
  onClick: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const label = t('appRail.activity', 'Activity')
  const dotId = useId()
  return (
    <RailItem tooltip={label}>
      <AppRailButton
        itemId="activity"
        className="relative"
        icon={
          <>
            <Bell size={APP_RAIL_ICON_SIZE} strokeWidth={APP_RAIL_ICON_STROKE_WIDTH} aria-hidden />
            {/* Always mounted: with the list collapsed, the rail is the only place left to show it. */}
            <ActivityRailDot id={dotId} />
          </>
        }
        label={label}
        active={active}
        aria-expanded={expanded}
        aria-controls={controls}
        // The button's name stays "Activity"; the dot's text describes it while it shows.
        aria-describedby={dotId}
        tabStop={tabStop}
        onPointerEnter={preloadActivityInbox}
        onFocus={preloadActivityInbox}
        onClick={onClick}
      />
    </RailItem>
  )
}

/** Its own leaf, so a change in what needs you re-renders only the dot and never the rail. */
const ActivityRailDot = React.memo(function ActivityRailDot({
  id
}: {
  id: string
}): React.JSX.Element {
  const t = useTranslate()
  const attention = useActivityInboxAttention()
  const { checkBotKeys, unreadMarkBotKeys } = attention
  const messages = useHasOwnerMessages(useShownOwnerMessage())
  const hasActivity = attention.hasActivity || messages
  return (
    <>
      {/* Mounted while the inbox is open too (it stands down then), so closing the inbox re-reads nothing. */}
      {unreadMarkBotKeys ? (
        // A failed chunk load is a LazyChunkLoadError, which the boundary never reports; a real crash is.
        <RecoverableRenderErrorBoundary
          boundaryId="activity-unread-mark-pruner"
          surface="sidebar"
          fallback={renderNothing}
        >
          <Suspense fallback={null}>
            <ActivityInboxUnreadMarkPruner botKeys={unreadMarkBotKeys} />
          </Suspense>
        </RecoverableRenderErrorBoundary>
      ) : null}
      {checkBotKeys ? (
        <RecoverableRenderErrorBoundary
          boundaryId="activity-hidden-items-check"
          surface="sidebar"
          fallback={() => <CheckedBotsLoud botKeys={checkBotKeys} />}
        >
          <Suspense fallback={null}>
            <ActivityInboxHiddenItemsCheck botKeys={checkBotKeys} />
          </Suspense>
        </RecoverableRenderErrorBoundary>
      ) : null}
      {/* Always present, so the button's aria-describedby never names a missing element; empty without activity. */}
      <span id={id} className="sr-only">
        {hasActivity ? t('appRail.activityNew', 'New activity') : ''}
      </span>
      {hasActivity ? (
        <span
          aria-hidden
          // The workspace cards' unread dot, ringed in the rail's color so it reads as cut out of the bell.
          className="pointer-events-none absolute top-[5px] right-[5px] size-[7px] rounded-full bg-unread ring-2 ring-worktree-sidebar"
        />
      ) : null}
    </>
  )
})
