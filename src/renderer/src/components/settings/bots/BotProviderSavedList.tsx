import { Trash2 } from 'lucide-react'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import type { ProviderConfigPublicView } from '../../../../../shared/bots/bot-provider-types'

export function BotProviderSavedList({
  providers,
  boundProviderId,
  selectable,
  busy,
  onSelect,
  onDelete
}: {
  providers: readonly ProviderConfigPublicView[]
  boundProviderId?: string
  selectable: boolean
  busy: boolean
  onSelect?: (provider: ProviderConfigPublicView) => void
  onDelete: (provider: ProviderConfigPublicView) => void
}): React.JSX.Element {
  const t = useTranslate()

  return (
    <div className="flex flex-col gap-1.5">
      {providers.map((item) => {
        const referencedBy = item.referencedByBots ?? []
        const isBound = item.id === boundProviderId
        const botNames = referencedBy.map((entry) => entry.name).join(', ')
        return (
          <div
            key={item.id}
            className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-border bg-background/50 px-2.5 py-1.5"
          >
            <div className="flex min-w-0 flex-1 flex-wrap items-center gap-1.5">
              {selectable && onSelect ? (
                <Button
                  type="button"
                  variant={isBound ? 'default' : 'outline'}
                  size="sm"
                  disabled={busy}
                  onClick={() => onSelect(item)}
                >
                  {item.displayName}
                </Button>
              ) : (
                <span className="truncate text-xs font-medium text-foreground">
                  {item.displayName}
                </span>
              )}
              {!item.hasCredential ? (
                <Badge variant="warning">{t('settings.bots.provider.noKey', 'No key')}</Badge>
              ) : null}
              {referencedBy.length > 0 ? (
                <span className="truncate text-[11px] text-muted-foreground">
                  {t('settings.bots.provider.usedByBots', 'Used by: {{bots}}', {
                    bots: botNames
                  })}
                </span>
              ) : null}
            </div>
            <Button
              type="button"
              variant="ghost-destructive"
              size="xs"
              disabled={busy}
              aria-label={t('settings.bots.provider.deleteProviderNamed', 'Delete {{name}}', {
                name: item.displayName
              })}
              onClick={() => onDelete(item)}
            >
              <Trash2 className="size-3" />
              {t('common.delete', 'Delete')}
            </Button>
          </div>
        )
      })}
    </div>
  )
}
