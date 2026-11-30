import { useEffect, useState } from 'react'
import { AccessibilityInfo, Platform } from 'react-native'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import type { MobileWebShellSessionState } from '../session/mobile-web-shell-session-contract'
import type { MobileWebShellNoticeView } from '../session/use-shell-check-custody'

// What the one banner slot above a ready page shows.
export type ShellNoticeSlot =
  | { readonly kind: 'update'; readonly epoch: number; readonly id: number }
  | { readonly kind: 'route'; readonly message: string; readonly sessionId: string }
  | null

// The update notice wins while visible; a pending route notice shows once it is dismissed or cleared.
// Both are ready-only, and the route notice keeps its own per-document dismissal.
export function shellNoticeSlot(args: {
  readonly state: MobileWebShellSessionState
  readonly noticeView: MobileWebShellNoticeView
  readonly routeNotice: string | undefined
  readonly routeNoticeDismissedFor: string | null
}): ShellNoticeSlot {
  const { state, noticeView, routeNotice, routeNoticeDismissedFor } = args
  if (state.kind !== 'ready') {
    return null
  }
  const episode = noticeView.notice
  if (episode !== null && !episode.dismissed) {
    return { kind: 'update', epoch: noticeView.epoch, id: episode.id }
  }
  return routeNotice && routeNoticeDismissedFor !== state.sessionId
    ? { kind: 'route', message: routeNotice, sessionId: state.sessionId }
    : null
}

// The slot's banner. The route notice keeps its session-keyed dismissal here, so a new generation's
// refusal still appears; the update notice is dismissed by the epoch and episode it was rendered with.
export function useShellNoticeBanner(args: {
  readonly state: MobileWebShellSessionState
  readonly noticeView: MobileWebShellNoticeView
  readonly routeNotice: string | undefined
  readonly dismissNotice: (epoch: number, id: number) => void
}): ShellNoticeBanner | null {
  const t = useMobileTranslation()
  const [routeNoticeDismissedFor, setRouteNoticeDismissedFor] = useState<string | null>(null)
  const slot = shellNoticeSlot({ ...args, routeNoticeDismissedFor })
  const banner: ShellNoticeBanner | null =
    slot === null
      ? null
      : slot.kind === 'update'
        ? {
            kind: 'update',
            // Do not promise a retry: the shell schedules no second update attempt; causes stay in Troubleshoot.
            message: t(
              'mobileWebShell.updateNotice.failed',
              "Couldn't update. Using the last working version."
            ),
            tone: 'failure',
            dismiss: () => args.dismissNotice(slot.epoch, slot.id)
          }
        : {
            kind: 'route',
            message: slot.message,
            tone: 'notice',
            dismiss: () => setRouteNoticeDismissedFor(slot.sessionId)
          }
  // iOS posts nothing for an inserted alert view; Android's live region already speaks, so announce on
  // iOS only, once per appearance (kind, episode and line), never on an unrelated render. Queued, so a
  // reveal that follows a dismiss tap's own feedback is not cut off.
  const appearance =
    slot === null || banner === null
      ? null
      : `${slot.kind}\u0000${slot.kind === 'update' ? slot.id : ''}\u0000${banner.message}`
  const message = banner?.message
  useEffect(() => {
    if (appearance !== null && message !== undefined && Platform.OS === 'ios') {
      AccessibilityInfo.announceForAccessibilityWithOptions(message, { queue: true })
    }
  }, [appearance, message])
  return banner
}

export type ShellNoticeBanner = {
  // Key the rendered banner by kind so a reveal is a new element, not new text under held focus.
  readonly kind: 'update' | 'route'
  readonly message: string
  readonly tone: 'failure' | 'notice'
  readonly dismiss: () => void
}
