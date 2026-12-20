import type React from 'react'
import { Pin, PinOff } from 'lucide-react'
import { ContextMenuItem } from '@/components/ui/context-menu'
import { useTranslate } from '@/i18n/use-translate'
import type { BotSidebarRowPin } from './use-bot-row-pin'

export function BotRowPinMenuItem({
  pin,
  disabled
}: {
  pin: BotSidebarRowPin
  disabled?: boolean
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <ContextMenuItem disabled={disabled} onSelect={pin.onToggle}>
      {pin.pinned ? <PinOff className="size-3.5" /> : <Pin className="size-3.5" />}
      {pin.pinned ? t('bots.row.unpin', 'Unpin') : t('bots.row.pin', 'Pin')}
    </ContextMenuItem>
  )
}
