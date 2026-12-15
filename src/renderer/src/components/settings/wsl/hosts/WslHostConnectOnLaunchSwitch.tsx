import { Switch } from '@/components/ui/switch'
import { useTranslate } from '@/i18n/use-translate'

/** #49559: the SSH host's "Reconnect on launch" switch, for a WSL host. */
export function WslHostConnectOnLaunchSwitch({
  checked,
  disabled,
  onCheckedChange
}: {
  checked: boolean
  disabled: boolean
  onCheckedChange: (checked: boolean) => void
}): React.JSX.Element {
  const t = useTranslate()
  const label = t('auto.components.settings.wslHosts.connectOnLaunch', 'Connect on launch')
  return (
    <div className="flex items-start justify-between gap-4 py-1 text-xs">
      <div className="min-w-0 flex-1 space-y-0.5">
        <p className="font-medium">{label}</p>
        <p className="text-muted-foreground">
          {t(
            'auto.components.settings.wslHosts.connectOnLaunchHelp',
            'When on, Orca connects this host at launch if its distro is already running. Orca never starts a stopped distro for this.'
          )}
        </p>
      </div>
      <Switch
        checked={checked}
        disabled={disabled}
        onCheckedChange={onCheckedChange}
        aria-label={label}
      />
    </div>
  )
}
