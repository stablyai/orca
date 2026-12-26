import { Input } from '../../../ui/input'
import { Label } from '../../../ui/label'
import { useTranslate } from '@/i18n/use-translate'

export function RuntimePairingCustomAddressField({
  address,
  invalid,
  onAddressChange
}: {
  address: string
  invalid: boolean
  onAddressChange: (address: string) => void
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <div className="space-y-1">
      <Label htmlFor="runtime-pairing-custom-address">
        {t(
          'auto.components.settings.RuntimePairingUrlGenerator.custom-title',
          'Custom connection address'
        )}
      </Label>
      <Input
        id="runtime-pairing-custom-address"
        value={address}
        onChange={(event) => onAddressChange(event.target.value)}
        placeholder={t(
          'auto.components.settings.RuntimePairingUrlGenerator.45cf476df3',
          'host, host:port, or wss://host/path'
        )}
        className="font-mono"
        aria-invalid={invalid}
        aria-describedby="runtime-pairing-custom-address-help"
        autoFocus
      />
      <p
        id="runtime-pairing-custom-address-help"
        className={invalid ? 'text-xs text-destructive' : 'text-xs text-muted-foreground'}
      >
        {invalid
          ? t(
              'auto.components.settings.RuntimePairingUrlGenerator.customInvalid',
              'Enter a valid host, host:port, IPv6 address, or ws(s):// URL.'
            )
          : t(
              'auto.components.settings.RuntimePairingUrlGenerator.custom-hint',
              'Enter a host, host:port, or a ws(s):// URL.'
            )}
      </p>
    </div>
  )
}
