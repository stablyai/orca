import { ChevronRight } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { SETTINGS_GROUP_SCROLL_ROW_LIMIT } from '../../section-layout/SettingsGroup'
import { browserPasswordHostOf } from './browser-passwords-copy'

/** Sites the user told the save offer to skip; removing one lets Orca offer again there. */
export function BrowserPasswordNeverList({
  origins,
  onRemove
}: {
  origins: string[]
  onRemove: (origin: string) => void
}): React.JSX.Element | null {
  const t = useTranslate()
  if (origins.length === 0) {
    return null
  }
  return (
    <Collapsible>
      <CollapsibleTrigger asChild>
        <Button type="button" variant="ghost" size="xs" className="-ml-1.5">
          {t('settings.browser.passwords.neverHeading', 'Never saved for {{count}} sites', {
            count: origins.length,
            defaultValue_one: 'Never saved for {{count}} site'
          })}
          <ChevronRight className="transition-transform in-data-[state=open]:rotate-90" />
        </Button>
      </CollapsibleTrigger>
      <CollapsibleContent>
        <div
          className={cn(
            'mt-1 divide-y divide-border/50',
            // Past five sites the list scrolls, at about five and a half rows.
            origins.length > SETTINGS_GROUP_SCROLL_ROW_LIMIT &&
              'max-h-[12.75rem] scrollbar-sleek scrollbar-sleek-persistent overflow-y-auto overscroll-contain'
          )}
        >
          {origins.map((origin) => (
            <div key={origin} className="flex items-center gap-3 py-1.5">
              <div className="min-w-0 flex-1 truncate text-xs">{browserPasswordHostOf(origin)}</div>
              <Button type="button" variant="ghost" size="xs" onClick={() => onRemove(origin)}>
                {t('settings.browser.passwords.removeNever', 'Remove')}
              </Button>
            </div>
          ))}
        </div>
      </CollapsibleContent>
    </Collapsible>
  )
}
