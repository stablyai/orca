import { useEffect, useState } from 'react'
import { createPortal } from 'react-dom'
import { selectWorkspaceListShown } from '@/components/app-rail/app-rail-layout'
import { sidebarPreviewActive } from '#shared/settings/sidebar-sections-intro'
import { useUnifiedIntroShowing } from '@/components/sidebar/unified-intro/launcher-intro'
import { useSetupScriptPromptShowing } from '@/components/sidebar/setup-script-prompts/setup-script-prompt-visibility'
import { openAppHttpLink } from '@/lib/browser/navigation/app-http-link-open'
import { useCornerCardTurn } from '@/lib/notifications/corner-card-turns'
import { trackPromoCard, useTrackPromoCardShown } from '@/lib/notifications/promo-card-telemetry'
import { useAppStoreFields } from '@/store/use-app-store-keys'
import type { RemoteAnnouncement } from '#shared/announcements/remote-announcement'
import { AnnouncementCard } from './AnnouncementCard'
import { AnnouncementDialog } from './AnnouncementDialog'
import { closeAnnouncement, noteCornerShown, useCurrentAnnouncement } from './announcement-state'

export default function AnnouncementHost({
  published
}: {
  published: readonly RemoteAnnouncement[]
}): React.JSX.Element | null {
  const current = useCurrentAnnouncement(published)
  return current ? (
    <Announcement
      key={current.id}
      announcement={current}
      dismiss={() => closeAnnouncement(current.id, published)}
    />
  ) : null
}

function Announcement({
  announcement,
  dismiss
}: {
  announcement: RemoteAnnouncement
  dismiss: () => void
}): React.JSX.Element {
  const [reading, setReading] = useState(false)
  const { action, demos } = announcement
  const corner = announcement.design === 'corner'
  const turn = useCornerCardTurn('announcement', corner)
  useTrackPromoCardShown('announcement', turn)
  const showingCorner = turn || (corner && reading)
  useEffect(
    () => (showingCorner ? noteCornerShown(announcement.id) : undefined),
    [showingCorner, announcement.id]
  )
  const close = (): void => {
    if (corner && !reading) {
      trackPromoCard('announcement', 'dismissed')
    }
    dismiss()
  }
  const follow = (): void => {
    if (action && openAppHttpLink(action.url) !== 'none') {
      dismiss()
    }
  }
  const open = (): void => {
    if (corner) {
      trackPromoCard('announcement', 'accepted')
    }
    if (!corner || demos || !action) {
      setReading(true)
    } else {
      follow()
    }
  }
  const card = <AnnouncementCard announcement={announcement} onOpen={open} onClose={close} />
  return (
    <>
      {corner ? turn ? card : null : <SidebarAnnouncement>{card}</SidebarAnnouncement>}
      {reading && (
        <AnnouncementDialog
          announcement={announcement}
          demos={demos ?? []}
          open
          onAction={follow}
          onClose={close}
        />
      )}
    </>
  )
}

function SidebarAnnouncement({
  children
}: {
  children: React.ReactNode
}): React.JSX.Element | null {
  const introShowing = useUnifiedIntroShowing()
  const setupPromptShowing = useSetupScriptPromptShowing()
  const shown = useAppStoreFields(
    [
      'sidebarOpen',
      'settings',
      'appRailIntroStage',
      'activeView',
      'activeContextualTourId',
      'activeModal'
    ],
    (state) =>
      selectWorkspaceListShown(state) &&
      state.activeContextualTourId === null &&
      state.activeModal === 'none' &&
      state.appRailIntroStage !== 'preview' &&
      !sidebarPreviewActive(state.settings?.sidebarSectionsIntro)
  )
  return shown && !introShowing && !setupPromptShowing
    ? createPortal(<FloatingAnnouncement>{children}</FloatingAnnouncement>, document.body)
    : null
}

export function FloatingAnnouncement({
  children
}: {
  children: React.ReactNode
}): React.JSX.Element {
  return (
    <div
      className="pointer-events-none fixed top-10 z-40 flex w-80 flex-col justify-end"
      style={{
        // Why: stay off the workspace, where docked DevTools, a native view, would paint over the card.
        maxWidth: 'calc(anchor-size(--orca-sidebar-footer width, 100vw) - 1.5rem)',
        left: 'calc(anchor(--orca-sidebar-footer left, -100vw) + 0.75rem)',
        bottom: 'calc(anchor(--orca-sidebar-footer top, 100vh) + 0.5rem)'
      }}
    >
      <div className="pointer-events-auto max-h-full overflow-y-auto rounded-xl shadow-notice scrollbar-sleek">
        {children}
      </div>
    </div>
  )
}
