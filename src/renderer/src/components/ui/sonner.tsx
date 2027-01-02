import {
  CircleCheckIcon,
  InfoIcon,
  Loader2Icon,
  OctagonXIcon,
  TriangleAlertIcon
} from 'lucide-react'
import { useEffect, useRef, type SyntheticEvent } from 'react'
import { Toaster as Sonner, useSonner, type ToasterProps } from 'sonner'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { MODAL_OVERLAY_CHILD_SELECTOR } from '@/lib/overlay-interaction/body-overlay-attributes'
import { keepPaneFocusPressProps } from '@/lib/overlay-interaction/focus-keeping-press'
import {
  NOTIFICATION_CARD_STACK_BOTTOM,
  NOTIFICATION_CARD_STACK_HEIGHT_VAR
} from '@/lib/notifications/notification-card-stack-height'
import { useNotificationCardLayoutVarReader } from '@/lib/notifications/notification-card-layout-vars'
import { recordToasts } from '@/lib/notifications/toast-history'
import { useToasterModalLayer } from './toaster-modal-layer'
import { useTranslate } from '@/i18n/use-translate'

// Why: a short outcome reads best with its action beside it; the toaster's default wraps actions below.
export const INLINE_ACTION_CLASS_NAMES = {
  content: '!basis-0',
  actionButton: '!m-0 !self-center'
}

// Why: a two-way choice ends at the right edge on every row it wraps to, the way the Windows terminal
// weight notice keeps Okay at the end; ml-0 drops the icon indent main.css gives the first button.
export const TRAILING_ACTIONS_CLASS_NAMES = {
  toast: '!justify-end',
  cancelButton: '!ml-0'
}

// Why: scope to real modals; Radix menus/selects also set body pointer-events:none.
function isModalOverlayOpen(element: Element): boolean {
  return element.ownerDocument.body.querySelector(MODAL_OVERLAY_CHILD_SELECTOR) !== null
}

function blockModalToastInteraction(event: SyntheticEvent): void {
  const target = event.target
  if (
    target instanceof Element &&
    target.closest('[data-sonner-toast]') !== null &&
    target.closest('[data-close-button]') === null &&
    isModalOverlayOpen(target)
  ) {
    event.preventDefault()
    event.stopPropagation()
  }
}

const TOASTER_OFFSET = {
  bottom: `calc(${NOTIFICATION_CARD_STACK_BOTTOM} + env(safe-area-inset-bottom, 0px) + var(${NOTIFICATION_CARD_STACK_HEIGHT_VAR}, 0px))`,
  // Why 1rem: the cards' right edge, so a toast above them lines up instead of jutting left.
  right: '1rem'
}

const TOASTER_STYLE: React.CSSProperties & Record<`--${string}`, string> = {
  '--normal-bg': 'var(--notice-surface)',
  '--normal-text': 'var(--popover-foreground)',
  '--normal-border': 'var(--notice-border)',
  '--border-radius': 'var(--radius)',
  '--width': 'min(26rem, calc(100vw - 2rem))'
}

const Toaster = ({ toastOptions, ...props }: ToasterProps) => {
  const t = useTranslate()
  const theme = useAppStoreKey('settings', (settings) => settings?.theme) || 'system'
  const wrapperRef = useRef<HTMLDivElement>(null)
  useNotificationCardLayoutVarReader(wrapperRef)
  const duration = useAppStoreKey('settings', (settings) => settings?.notifications?.toastDuration)
  const { toasts } = useSonner()
  useEffect(() => recordToasts(toasts), [toasts])
  const { raised, trackActionOverModal } = useToasterModalLayer(wrapperRef, toasts)
  // Lowered behind a modal, toasts keep #32065's close-only gate; raised, their actions run.
  const gateModalToastInteraction = (event: SyntheticEvent): void => {
    if (raised) {
      trackActionOverModal(event)
    } else {
      blockModalToastInteraction(event)
    }
  }

  return (
    <div
      ref={wrapperRef}
      data-toasts-raised={raised ?? undefined}
      onPointerDownCapture={(event) => {
        if (
          event.target instanceof Element &&
          event.target.closest('[data-close-button]') &&
          isModalOverlayOpen(event.target)
        ) {
          // Toast interactions must not reach the backdrop or move modal focus.
          event.preventDefault()
          event.stopPropagation()
        } else {
          blockModalToastInteraction(event)
        }
      }}
      onMouseDown={(event) => {
        if (event.target instanceof Element && event.target.closest('[data-close-button]')) {
          keepPaneFocusPressProps.onMouseDown(event)
        }
      }}
      onClickCapture={gateModalToastInteraction}
      onAuxClickCapture={raised ? undefined : blockModalToastInteraction}
      onContextMenuCapture={raised ? undefined : blockModalToastInteraction}
    >
      <Sonner
        theme={theme as ToasterProps['theme']}
        position="bottom-right"
        duration={
          duration === 'manual'
            ? Infinity
            : duration && duration !== 'default'
              ? Number(duration) * 1000
              : undefined
        }
        // Clear the status bar, then any notification cards in this corner, at both breakpoints.
        offset={TOASTER_OFFSET}
        mobileOffset={TOASTER_OFFSET}
        className="toaster group"
        icons={{
          success: <CircleCheckIcon className="size-4" />,
          info: <InfoIcon className="size-4" />,
          warning: <TriangleAlertIcon className="size-4" />,
          error: <OctagonXIcon className="size-4" />,
          loading: <Loader2Icon className="size-4 animate-spin" />
        }}
        style={TOASTER_STYLE}
        containerAriaLabel={t('auto.components.ui.sonner.notifications', 'Notifications')}
        {...props}
        toastOptions={{
          closeButtonAriaLabel: t('auto.components.ui.sonner.closeToast', 'Close toast'),
          ...toastOptions
        }}
      />
    </div>
  )
}

export { Toaster }
