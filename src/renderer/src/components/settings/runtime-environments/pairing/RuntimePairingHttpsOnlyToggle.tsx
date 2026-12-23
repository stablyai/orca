import { Label } from '../../../ui/label'
import { Switch } from '../../../ui/switch'
import { useTranslate } from '@/i18n/use-translate'

export function RuntimePairingHttpsOnlyToggle({
  checked,
  onCheckedChange
}: {
  checked: boolean
  onCheckedChange: (checked: boolean) => void
}): React.JSX.Element {
  const t = useTranslate()
  const label = t(
    'auto.components.settings.RuntimePairingUrlGenerator.httpsOnlyLabel',
    'Require HTTPS for browser links'
  )
  return (
    <div className="flex items-center justify-between gap-4">
      <div className="space-y-0.5">
        <Label htmlFor="runtime-pairing-https-only">{label}</Label>
        <p className="text-xs text-muted-foreground">
          {t(
            'auto.components.settings.RuntimePairingUrlGenerator.httpsOnlyHelp',
            'Offer a browser link only for an HTTPS endpoint or this computer. Access links for Orca clients are unaffected.'
          )}
        </p>
      </div>
      <Switch
        id="runtime-pairing-https-only"
        checked={checked}
        onCheckedChange={onCheckedChange}
        aria-label={label}
      />
    </div>
  )
}
