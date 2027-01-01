import { useState } from 'react'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '@/components/ui/dialog'
import { useTranslate } from '@/i18n/use-translate'
import type { SettingsHostScope } from '@/runtime/hosts/selection/settings-host-scope'
import type { GlobalSettings } from '#shared/settings/global-settings-types'
import { SettingsSwitchRow } from '../form-controls/SettingsFormControls'
import { SearchableSetting } from '../section-layout/SearchableSetting'
import type { SettingsSearchEntry } from '../search/settings-search'
import {
  getHostSettingUnsupportedNote,
  getHostSettingUpdateFailedMessage,
  useHostSetting,
  useSettingsHostLabel
} from '../host-scope/use-host-setting'

export function OpenBotItemsSetting({
  hostScope,
  settings,
  updateSettings,
  search,
  disabled,
  onSaved
}: {
  hostScope: SettingsHostScope
  settings: GlobalSettings | null
  updateSettings: (updates: Partial<GlobalSettings>) => Promise<void> | void
  search: SettingsSearchEntry
  disabled: boolean
  onSaved: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const host = useSettingsHostLabel(hostScope.target)
  const [confirming, setConfirming] = useState(false)
  const { setting, readOnly, update } = useHostSetting({
    owner: hostScope.target,
    settingKey: 'cleanUpWorkspacesWithOpenBotItems',
    localSettings: settings ?? {},
    updateLocalSettings: updateSettings,
    updateFailedMessage: getHostSettingUpdateFailedMessage(host, t)
  })
  const enabled = setting.state === 'ready' && setting.value
  const save = async (value: boolean) => {
    if (await update(value)) {
      onSaved()
    }
  }
  return (
    <>
      <SearchableSetting {...search}>
        <SettingsSwitchRow
          label={search.title}
          description={
            setting.state === 'unsupported' || readOnly
              ? getHostSettingUnsupportedNote(host, t)
              : search.description
          }
          checked={enabled}
          disabled={disabled || readOnly || setting.state !== 'ready'}
          ariaLabel={search.title}
          onChange={() => (enabled ? void save(false) : setConfirming(true))}
        />
      </SearchableSetting>
      <Dialog open={confirming} onOpenChange={setConfirming}>
        <DialogContent surface="security">
          <DialogHeader>
            <DialogTitle>{search.title}?</DialogTitle>
            <DialogDescription>
              {t(
                'components.settings.workspaceCleanup.openBotItems.confirm',
                'This applies to all cleanup rules on this host, including custom project rules. Git-ignored files in a deleted workspace cannot be recovered.'
              )}
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="ghost" onClick={() => setConfirming(false)}>
              {t('components.settings.workspaceCleanup.enable.cancel', 'Cancel')}
            </Button>
            <Button
              variant="destructive"
              onClick={() => {
                setConfirming(false)
                void save(true)
              }}
            >
              {t('components.settings.workspaceCleanup.openBotItems.turnOn', 'Turn on')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  )
}
