import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'

export function BotChatsSkeleton({ toolbar = false }: { toolbar?: boolean }): React.JSX.Element {
  const t = useTranslate()
  return (
    <div role="status" className={toolbar ? '@container px-2 pt-2.5' : undefined}>
      <span className="sr-only">{t('bots.chats.loading', 'Loading chats…')}</span>
      <div aria-hidden="true">
        {toolbar ? (
          <div className="px-0.5 pb-2">
            <div className="h-7 w-full rounded-md bg-muted/60" />
          </div>
        ) : null}
        {['w-24', 'w-32', 'w-20'].map((titleWidth) => (
          <div key={titleWidth} className="flex min-w-0 items-start gap-2 px-2 py-1.5">
            <div className="flex h-5 w-4 shrink-0 items-center justify-center">
              <div className="size-3.5 rounded bg-muted/60" />
            </div>
            <div className="flex min-w-0 flex-1 flex-col">
              <div className="flex h-5 items-center">
                <div className={cn('h-3 max-w-full rounded bg-muted', titleWidth)} />
              </div>
              <div className="flex h-4 items-center">
                <div className="h-2.5 w-3/4 rounded bg-muted/60" />
              </div>
            </div>
          </div>
        ))}
      </div>
    </div>
  )
}
