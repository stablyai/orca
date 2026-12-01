import { useTranslate } from '@/i18n/use-translate'
import { SettingsSwitchRow } from '../../form-controls/SettingsFormControls'
import { ServerRowStatusLabel } from '../../host-rows/ServerListRow'

/** One paired server's switch: whether its agents may message agents on `targetHost` without asking.
 *  The one owner of this switch, on a server's Settings row and in both pairing dialogs. */
export function PairedServerAgentAccessSwitch({
  serverName,
  targetHost,
  checked,
  onCheckedChange,
  disabled = false,
  unsupported = false,
  variant
}: {
  serverName: string
  /** Where the agents run; "this computer" by default. */
  targetHost?: string
  checked: boolean
  onCheckedChange: (allowed: boolean) => void
  disabled?: boolean
  /** The server's Orca can't send these messages: the switch can't turn on until its update, but a
   *  saved allowance still shows on and can be turned off. */
  unsupported?: boolean
  variant: 'settings' | 'pairing'
}): React.JSX.Element {
  const t = useTranslate()
  const server = serverName.trim() || t('settings.pairedServerAccess.thisServer', 'this server')
  const host = targetHost ?? t('settings.pairedServerAccess.thisComputer', 'this computer')
  const title = t(
    'settings.pairedServerAccess.title',
    'Let agents on {{server}} message bots on {{host}}',
    { server, host }
  )
  const description = unsupported
    ? t('settings.pairedServerAccess.updateServer', 'Update Orca on {{server}}', { server })
    : variant === 'pairing'
      ? t(
          'settings.pairedServerAccess.pairingDescription',
          'Agents and bots on {{server}} can message local bots without asking.',
          { server }
        )
      : t(
          'settings.pairedServerAccess.description',
          'Allows coding agents, workers, and bots on {{server}} to message bots on {{host}} without asking. Cleared if you remove {{server}}.',
          { server, host }
        )
  const active = variant === 'settings' && checked && !unsupported
  return (
    <div className="rounded-md border border-border bg-background px-3">
      <SettingsSwitchRow
        label={
          <span className="inline-flex flex-wrap items-center gap-x-2 gap-y-1">
            {title}
            {active ? (
              <ServerRowStatusLabel
                status={{
                  label: t('settings.pairedServerAccess.active', 'Active'),
                  tone: 'success'
                }}
              />
            ) : null}
          </span>
        }
        ariaLabel={title}
        description={description}
        checked={checked}
        onChange={() => onCheckedChange(!checked)}
        disabled={disabled || (unsupported && !checked)}
      />
    </div>
  )
}
