import { getRunningSessionSwitchSearchEntry } from './account-switch-running-search'
import type { AccountSwitchRunningSessionsPreference } from '../../../../../shared/agent-accounts/manual-account-switch-types'
import type { GlobalSettings } from '../../../../../shared/settings/global-settings-types'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import { useTranslate } from '@/i18n/use-translate'
import {
  getHostSettingUnsupportedNote,
  useHostSetting,
  useSettingsHostLabel
} from '../host-scope/use-host-setting'
import { Label } from '../../ui/label'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '../../ui/select'
import { SearchableSetting } from '../section-layout/SearchableSetting'

const CHOICES: readonly AccountSwitchRunningSessionsPreference[] = ['ask', 'move', 'keep']
const isChoice = (value: string): value is AccountSwitchRunningSessionsPreference =>
  CHOICES.some((choice) => choice === value)

/** What a manual account switch does with chats and terminals already running, for every agent. */
export function AccountSwitchRunningSetting({
  owner,
  settings,
  updateSettings
}: {
  owner: RuntimeClientTarget
  settings: GlobalSettings
  updateSettings: (updates: Partial<GlobalSettings>) => Promise<void> | void
}): React.JSX.Element {
  const t = useTranslate()
  const host = useSettingsHostLabel(owner)
  const { title, description, keywords } = getRunningSessionSwitchSearchEntry()
  const { setting, readOnly, update } = useHostSetting({
    owner,
    settingKey: 'accountSwitchRunningSessions',
    localSettings: settings,
    updateLocalSettings: updateSettings,
    updateFailedMessage: t('accounts.runningSwitch.saveFailed', "Couldn't save this setting.")
  })
  const unsupported = setting.state === 'unsupported' || readOnly
  return (
    <SearchableSetting
      forceVisible
      title={title}
      description={description}
      keywords={keywords}
      className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 py-3"
    >
      <div className="min-w-0 flex-1 basis-64 space-y-0.5">
        <Label>{title}</Label>
        <p className="text-xs text-muted-foreground">
          {unsupported ? getHostSettingUnsupportedNote(host, t) : description}
        </p>
      </div>
      <Select
        value={setting.state === 'ready' ? setting.value : 'ask'}
        disabled={setting.state !== 'ready' || readOnly}
        onValueChange={(next) => {
          if (isChoice(next)) {
            void update(next)
          }
        }}
      >
        <SelectTrigger size="sm" className="min-w-52 max-w-full" aria-label={title}>
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          <SelectItem value="ask">{t('accounts.runningSwitch.ask', 'Ask each time')}</SelectItem>
          <SelectItem value="move">
            {t('accounts.runningSwitch.move', 'Move to new account')}
          </SelectItem>
          <SelectItem value="keep">
            {t('accounts.runningSwitch.keep', 'Keep on current account')}
          </SelectItem>
        </SelectContent>
      </Select>
    </SearchableSetting>
  )
}
