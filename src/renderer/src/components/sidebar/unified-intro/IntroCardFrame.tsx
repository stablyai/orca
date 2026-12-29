import type { ReactNode } from 'react'
import { Card } from '@/components/ui/card'
import { NoticeCloseButton } from '@/components/ui/notice-close-button'
import { NOTIFICATION_CARD_STACK_BOTTOM } from '@/lib/notifications/notification-card-stack-height'

/** The bottom-left spot beside the sidebar that the offer and what follows it share. */
export function IntroCardFrame({
  headingId,
  closeLabel,
  disabled = false,
  onClose,
  onFocusChange,
  children
}: {
  headingId: string
  closeLabel: string
  disabled?: boolean
  onClose: () => void
  onFocusChange?: (focused: boolean) => void
  children: ReactNode
}): React.JSX.Element {
  return (
    <div
      data-paints-over-native-views=""
      style={{ bottom: NOTIFICATION_CARD_STACK_BOTTOM }}
      className="fixed left-3 z-50 w-[22.25rem] max-w-[calc(100vw-1.5rem)] animate-in fade-in-0 motion-safe:slide-in-from-bottom-3"
      onFocus={() => onFocusChange?.(true)}
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget)) {
          onFocusChange?.(false)
        }
      }}
      onKeyDown={(event) => {
        if (!disabled && event.key === 'Escape') {
          event.stopPropagation()
          onClose()
        }
      }}
    >
      <Card
        size="notice"
        role="complementary"
        aria-labelledby={headingId}
        className="relative overflow-visible"
      >
        <NoticeCloseButton disabled={disabled} label={closeLabel} onClick={onClose} />
        {children}
      </Card>
    </div>
  )
}
