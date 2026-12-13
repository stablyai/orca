import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { useTranslate } from '@/i18n/use-translate'

/** A calm one-time card: badge and title with Got it beside them, the reassurance under the title. */
export function TerminalAttentionDeprecatedToast({
  onGotIt
}: {
  onGotIt: () => void
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <Card size="notice" className="w-full max-w-[26rem]">
      {/* The notice size leaves padding to its content. */}
      <div className="flex items-center gap-3 py-3 pr-3 pl-3.5 text-popover-foreground">
        <div className="min-w-0 flex-1">
          <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
            {/* paneLabel takes its color from the parent; the quieter description tone keeps it calm. */}
            <span className="flex shrink-0 text-[var(--notice-description)]">
              <Badge variant="paneLabel">
                {t('terminal.attentionDeprecated.badge', 'Experimental')}
              </Badge>
            </span>
            <p className="min-w-0 text-[13px] leading-snug font-semibold break-words">
              {t('terminal.attentionDeprecated.title', 'Terminal attention deprecated')}
            </p>
          </div>
          <p className="mt-0.5 text-[12.5px] leading-snug text-[var(--notice-description)] break-words">
            {t('terminal.attentionDeprecated.body', 'Tab and notification alerts still work.')}
          </p>
        </div>
        <Button variant="outline" size="xs-notice" onClick={onGotIt}>
          {t('terminal.attentionDeprecated.gotIt', 'Got it')}
        </Button>
      </div>
    </Card>
  )
}
