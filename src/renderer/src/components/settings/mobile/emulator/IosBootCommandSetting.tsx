import { useId, useState } from 'react'
import type { GlobalSettings } from '../../../../../../shared/settings/global-settings-types'
import { SettingsRow } from '../../form-controls/SettingsFormControls'
import { Input } from '../../../ui/input'
import { useTranslate } from '@/i18n/use-translate'
import { MOBILE_EMULATOR_SETTING_ANCHORS } from './mobile-emulator-search'

type IosBootCommandSettingProps = {
  savedCommand: string
  enabled: boolean
  updateSettings: (updates: Partial<GlobalSettings>) => Promise<void>
}

export function IosBootCommandSetting({
  savedCommand,
  enabled,
  updateSettings
}: IosBootCommandSettingProps): React.JSX.Element {
  const t = useTranslate()
  const inputId = useId()
  // Saved on blur or Enter, never mid-typing: any open pane could run a half-typed command.
  const [draft, setDraft] = useState<string | null>(null)
  const commit = (): void => {
    const next = draft?.trim()
    setDraft(null)
    if (next !== undefined && next !== savedCommand) {
      void updateSettings({ iosSimulatorBootCommand: next || null })
    }
  }
  return (
    <SettingsRow
      id={MOBILE_EMULATOR_SETTING_ANCHORS.iosBootCommand}
      alignTop
      htmlFor={inputId}
      label={t('emulator.boot.iosCommand', 'iOS Simulator boot command')}
      description={t(
        'emulator.boot.iosCommandDescription',
        'Runs on this Mac instead of `xcrun simctl boot`, with the simulator’s UDID as the last argument. Use full paths; shell syntax isn’t supported. If it fails, Orca shows its error and doesn’t boot the simulator. Agents and paired devices that open a simulator can trigger it, so keep the script outside workspaces that agents can edit.'
      )}
      control={
        <Input
          id={inputId}
          value={draft ?? savedCommand}
          disabled={!enabled}
          spellCheck={false}
          autoCapitalize="off"
          autoCorrect="off"
          variant="code"
          className="w-72 max-w-full"
          onChange={(event) => setDraft(event.target.value)}
          onBlur={commit}
          onKeyDown={(event) => {
            if (event.key === 'Enter' && !event.nativeEvent.isComposing) {
              commit()
            }
          }}
        />
      }
    />
  )
}
