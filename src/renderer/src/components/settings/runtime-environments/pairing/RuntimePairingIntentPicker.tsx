import { ToggleGroup, ToggleGroupItem } from '../../../ui/toggle-group'
import type { RuntimePairingIntent } from './runtime-pairing-link-state'
import { useTranslate } from '@/i18n/use-translate'

export function RuntimePairingIntentPicker({
  intent,
  onIntentChange
}: {
  intent: RuntimePairingIntent
  onIntentChange: (intent: RuntimePairingIntent) => void
}): React.JSX.Element {
  const t = useTranslate()
  const intentOptions: { value: RuntimePairingIntent; label: string; description: string }[] = [
    {
      value: 'another',
      label: t(
        'auto.components.settings.RuntimePairingUrlGenerator.anotherDevice',
        'Another device'
      ),
      description: t(
        'auto.components.settings.RuntimePairingUrlGenerator.anotherDeviceHelp',
        'Tailscale, LAN, or another reachable address'
      )
    },
    {
      value: 'local',
      label: t('auto.components.settings.RuntimePairingUrlGenerator.thisComputer', 'This computer'),
      description: t(
        'auto.components.settings.RuntimePairingUrlGenerator.localOnlyHelp',
        'A browser or Orca client on this computer'
      )
    },
    {
      value: 'custom',
      label: t(
        'auto.components.settings.RuntimePairingUrlGenerator.customAddress',
        'Custom address'
      ),
      description: t(
        'auto.components.settings.RuntimePairingUrlGenerator.customAddressHelp',
        'SSH tunnel, reverse proxy, or custom hostname'
      )
    }
  ]

  return (
    <div className="space-y-2">
      <div id="runtime-pairing-intent-label" className="text-sm font-medium">
        {t(
          'auto.components.settings.RuntimePairingUrlGenerator.whoOpens',
          'Who will open the link'
        )}
      </div>
      <ToggleGroup
        type="single"
        variant="segmented"
        size="sm"
        spacing={1}
        className="w-full"
        aria-labelledby="runtime-pairing-intent-label"
        value={intent}
        onValueChange={(value) => {
          const next = intentOptions.find((option) => option.value === value)
          if (next) {
            onIntentChange(next.value)
          }
        }}
      >
        {intentOptions.map((option) => (
          <ToggleGroupItem key={option.value} value={option.value} className="flex-1">
            {option.label}
          </ToggleGroupItem>
        ))}
      </ToggleGroup>
      <p className="text-xs text-muted-foreground">
        {intentOptions.find((option) => option.value === intent)?.description}
      </p>
    </div>
  )
}
