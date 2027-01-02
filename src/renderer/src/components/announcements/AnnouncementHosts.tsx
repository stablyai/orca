import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { selectWorkspaceListShown } from '@/components/app-rail/app-rail-layout'
import { sidebarPreviewActive } from '#shared/settings/sidebar-sections-intro'
import { useUnifiedIntroShowing } from '@/components/sidebar/unified-intro/launcher-intro'
import { useSetupScriptPromptShowing } from '@/components/sidebar/setup-script-prompts/setup-script-prompt-visibility'
import { useMountedRef } from '@/hooks/useMountedRef'
import { openAppHttpLinkReportingOutcome } from '@/lib/browser/navigation/app-http-link-open'
import { useCornerCardTurn } from '@/lib/notifications/corner-card-turns'
import { trackPromoCard, useTrackPromoCardShown } from '@/lib/notifications/promo-card-telemetry'
import { useAppStore } from '@/store/index'
import { useAppStoreFields, useAppStoreFieldsWhen } from '@/store/use-app-store-keys'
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
  const mountedRef = useMountedRef()
  const openingRef = useRef(false)
  const { action, demos } = announcement
  const corner = announcement.design === 'corner'
  const setupPromptShowing = useSetupScriptPromptShowing()
  const setupPromptVisible = useAppStoreFieldsWhen(
    corner && setupPromptShowing,
    ['sidebarOpen', 'settings', 'appRailIntroStage', 'activeView'],
    selectWorkspaceListShown,
    false
  )
  const turn = useCornerCardTurn('announcement', corner && !setupPromptVisible)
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
    if (!action || openingRef.current) {
      return
    }
    openingRef.current = true
    const acceptFromCard = corner && !reading
    // Why: an in-app link would leave Settings and drop its unsaved draft; the system browser keeps the page as is.
    const destination = useAppStore.getState().activeView === 'settings' ? 'system' : undefined
    void openAppHttpLinkReportingOutcome(action.url, destination ? { destination } : undefined)
      .catch(() => false)
      .then((opened) => {
        if (!mountedRef.current || !opened) {
          return
        }
        if (acceptFromCard) {
          trackPromoCard('announcement', 'accepted')
        }
        dismiss()
      })
      .finally(() => {
        openingRef.current = false
      })
  }
  const open = (): void => {
    if (!corner || demos || !action) {
      if (corner) {
        trackPromoCard('announcement', 'accepted')
      }
      setReading(true)
    } else {
      follow()
    }
  }
  const card = <AnnouncementCard announcement={announcement} onOpen={open} onClose={close} />
  return (
    <>
      {corner && turn && card}
      {!corner && !setupPromptShowing && <SidebarAnnouncement>{card}</SidebarAnnouncement>}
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
  return shown && !introShowing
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
      className="pointer-events-none fixed top-10 z-40 flex w-80 max-w-[calc(100vw-1.5rem)] flex-col justify-end"
      style={{
        left: 'calc(anchor(--orca-sidebar-footer left, -100vw) + 0.75rem)',
        bottom: 'calc(anchor(--orca-sidebar-footer top, 100vh) + 0.5rem)'
      }}
    >
      <div
        data-paints-over-native-views=""
        className="pointer-events-auto max-h-full overflow-y-auto rounded-xl shadow-notice scrollbar-sleek"
      >
        {children}
      </div>
    </div>
  )
}
