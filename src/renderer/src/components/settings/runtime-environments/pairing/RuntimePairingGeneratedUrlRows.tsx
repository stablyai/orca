import { Check, Copy } from 'lucide-react'
import { Button } from '../../../ui/button'
import { Label } from '../../../ui/label'
import { useIntlLocale, useTranslate } from '@/i18n/use-translate'
import { uiDateTimeFormat } from '@/i18n/ui-intl-formatters'
import type { RuntimePairingLinkExpiry } from './use-runtime-pairing-link-expiry'

export function GeneratedUrlRow({
  label,
  description,
  value,
  copied,
  onCopy
}: {
  label: string
  description?: string
  value: string
  copied: boolean
  onCopy: () => void
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <div className="space-y-1">
      <Label>{label}</Label>
      {description ? <p className="text-xs text-muted-foreground">{description}</p> : null}
      <div className="flex min-w-0 items-center gap-2 rounded-md border border-border/60 bg-background/70 px-2 py-1.5">
        <code className="min-w-0 flex-1 overflow-x-auto whitespace-nowrap text-[11px] text-muted-foreground">
          {value}
        </code>
        <Button
          type="button"
          variant="ghost"
          size="icon-xs"
          onClick={onCopy}
          aria-label={t(
            'auto.components.settings.RuntimePairingGeneratedUrlRows.0495f68959',
            'Copy {{value0}}',
            { value0: label }
          )}
        >
          {copied ? <Check className="size-3.5" /> : <Copy className="size-3.5" />}
        </Button>
      </div>
    </div>
  )
}

export function UnavailableUrlRow({
  label,
  description
}: {
  label: string
  description: string
}): React.JSX.Element {
  return (
    <div className="space-y-1">
      <Label>{label}</Label>
      <div className="rounded-md border border-border/60 px-2 py-1.5">
        <p className="text-xs text-muted-foreground">{description}</p>
      </div>
    </div>
  )
}

export function GeneratedLinkExpiryNote({
  linkExpiry
}: {
  linkExpiry: NonNullable<RuntimePairingLinkExpiry>
}): React.JSX.Element {
  const t = useTranslate()
  const intlLocale = useIntlLocale()
  return (
    <p className="text-xs text-muted-foreground">
      {linkExpiry.kind === 'expired'
        ? t('auto.components.settings.RuntimePairingUrlGenerator.linkExpired', 'Link expired')
        : t(
            'auto.components.settings.RuntimePairingUrlGenerator.unusedLinkExpires',
            'Unused link expires at {{time}}',
            {
              time: uiDateTimeFormat({ hour: 'numeric', minute: '2-digit' }, intlLocale).format(
                linkExpiry.at
              )
            }
          )}
    </p>
  )
}
