import type { ReactNode } from 'react'
import { Card } from '@/components/ui/card'
import { NoticeCloseButton } from '@/components/ui/notice-close-button'

/** The card that the offer and what follows it share, in the notification stack. */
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
      className="animate-in fade-in-0 motion-safe:slide-in-from-bottom-3"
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
