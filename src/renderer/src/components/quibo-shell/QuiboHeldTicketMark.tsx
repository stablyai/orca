import type React from 'react'
import { Badge } from '@/components/ui/badge'
import { useTranslate } from '@/i18n/use-translate'

/** A ticket nobody has launched yet. */
export function QuiboHeldTicketMark(): React.JSX.Element {
  const t = useTranslate()
  return (
    <Badge variant="compactOutline" className="shrink-0">
      {t('quibo.shell.heldTicket', 'Waiting for Launch')}
    </Badge>
  )
}
