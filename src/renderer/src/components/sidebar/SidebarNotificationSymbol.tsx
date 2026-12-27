import { Mail } from 'lucide-react'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { useAppStoreKey } from '@/store/use-app-store-keys'

export function useSidebarNotificationSymbols(): boolean {
  return useAppStoreKey('settings', (settings) => settings?.sidebarNotificationSymbols === true)
}

export function SidebarNotificationSymbol({
  kind,
  className,
  decorative = false
}: {
  kind: 'needs' | 'unread'
  className?: string
  decorative?: boolean
}): React.JSX.Element {
  const t = useTranslate()
  const needs = kind === 'needs'
  const label = needs
    ? t('sidebar.cardSlot.needsYou', 'Needs you')
    : t('bots.chats.unread', 'Unread')
  return (
    <span
      aria-hidden={decorative || undefined}
      role={decorative ? undefined : 'img'}
      aria-label={decorative ? undefined : label}
      className={cn(
        'inline-flex size-3.5 shrink-0 items-center justify-center align-text-bottom',
        needs
          ? 'rounded-sm bg-foreground text-xs leading-none font-bold text-background forced-colors:border'
          : 'text-foreground',
        className
      )}
    >
      {needs ? '!' : <Mail aria-hidden="true" className="size-full" strokeWidth={2.5} />}
    </span>
  )
}
