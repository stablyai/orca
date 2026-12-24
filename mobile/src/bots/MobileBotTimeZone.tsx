import { BOTS_TIMEZONE_RUNTIME_CAPABILITY } from '../../../src/shared/bot-runtime-capabilities'
import { timeZoneOptions } from '../automations/AutomationAdvancedRows'
import { useAutomationSheet } from '../automations/AutomationSheets'
import { PickerRow } from '../automations/BotAutomationWhenRows'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { SettingsSection } from '../settings/settings-screen-frame'
import { useRouteCapability } from '../worktree/execution-hosts/use-route-capability'

const COMPUTER_CLOCK = 'none'

/** The bot's one time zone, on the page of each schedule that follows it. */
export function MobileBotTimeZoneSection(props: {
  timezone: string | undefined
  footer?: string
  disabled: boolean
  save: (timezone: string | null) => void
}) {
  const t = useMobileTranslation()
  const supported = useRouteCapability(BOTS_TIMEZONE_RUNTIME_CAPABILITY)
  const sheet = useAutomationSheet()
  return (
    <>
      <SettingsSection footer={props.footer}>
        <PickerRow
          label={t('automations.mobile.timeZone', 'Time zone')}
          value={props.timezone ?? COMPUTER_CLOCK}
          options={[
            {
              value: COMPUTER_CLOCK,
              label: t('bots.timeZone.computerClock', 'Computer’s clock')
            },
            ...timeZoneOptions(props.timezone)
          ]}
          searchable
          present={sheet.present}
          disabled={props.disabled || !supported}
          onSelect={(value) => props.save(value === COMPUTER_CLOCK ? null : value)}
        />
      </SettingsSection>
      {sheet.host}
    </>
  )
}
