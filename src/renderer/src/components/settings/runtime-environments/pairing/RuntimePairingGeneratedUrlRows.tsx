import { Check, Copy } from 'lucide-react'
import { Button } from '../../../ui/button'
import { Label } from '../../../ui/label'
import { useRuntimePairingLinkQr } from './use-runtime-pairing-link-qr'
import { useTranslate } from '@/i18n/use-translate'

export function GeneratedUrlRow({
  label,
  description,
  value,
  qrAllowed = false,
  copied,
  onCopy
}: {
  label: string
  description?: string
  value: string
  qrAllowed?: boolean
  copied: boolean
  onCopy: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const qr = useRuntimePairingLinkQr({ url: value, label, allowed: qrAllowed })
  return (
    <div className="space-y-1">
      <Label>{label}</Label>
      {description ? <p className="text-xs text-muted-foreground">{description}</p> : null}
      <div className="flex min-w-0 items-center gap-2 rounded-md border border-border/60 bg-background/70 px-2 py-1.5">
        <code className="min-w-0 flex-1 overflow-x-auto whitespace-nowrap text-[11px] text-muted-foreground">
          {value}
        </code>
        {qr.toggle}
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
        <span role="status" className="sr-only">
          {copied && t('auto.components.editor.CheckRunCopyButton.copied', 'Copied')}
        </span>
      </div>
      {qr.panel}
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
