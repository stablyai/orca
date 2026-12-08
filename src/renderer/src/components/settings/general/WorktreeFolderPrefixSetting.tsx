import { useId } from 'react'
import type React from 'react'
import type {
  GlobalSettings,
  WorktreeFolderPrefixStrategy
} from '../../../../../shared/settings/global-settings-types'
import { SearchableSetting } from '../section-layout/SearchableSetting'
import { SettingsSegmentedControl } from '../form-controls/SettingsSegmentedControl'
import { DebouncedSettingsTextInput } from '../form-controls/DebouncedSettingsTextInput'
import { GENERAL_SETTING_ANCHORS } from './general-setting-anchors'
import type { SettingsHostScope } from '../host-scope/settings-host-scope'
import {
  getHostSettingUnsupportedNote,
  getHostSettingUpdateFailedMessage,
  useHostSetting,
  useSettingsHostLabel
} from '../host-scope/use-host-setting'
import { useTranslate } from '@/i18n/use-translate'
import { runtimeTargetEnvironmentId } from '@/runtime/rpc/targets/runtime-client-target'

/** The host that creates a workspace names its folder, so the prefix is read and written on that host. */
export function WorktreeFolderPrefixSetting({
  hostScope,
  settings,
  updateSettings
}: {
  hostScope: SettingsHostScope
  settings: GlobalSettings
  updateSettings: (updates: Partial<GlobalSettings>) => void | Promise<void>
}): React.JSX.Element {
  const t = useTranslate()
  const labelId = useId()
  const hostLabel = useSettingsHostLabel(hostScope.target)
  const hostArgs = {
    owner: hostScope.target,
    localSettings: settings,
    updateLocalSettings: updateSettings,
    updateFailedMessage: getHostSettingUpdateFailedMessage(hostLabel, t)
  }
  const strategy = useHostSetting({ ...hostArgs, settingKey: 'worktreeFolderPrefix' })
  const custom = useHostSetting({ ...hostArgs, settingKey: 'worktreeFolderPrefixCustom' })
  const ready =
    hostScope.available && strategy.setting.state === 'ready' && custom.setting.state === 'ready'
  const unsupported =
    strategy.setting.state === 'unsupported' || custom.setting.state === 'unsupported'
  const value: WorktreeFolderPrefixStrategy =
    strategy.setting.state === 'ready' ? strategy.setting.value : 'none'
  const description = t(
    'settings.general.folder.prefix.description',
    'Start new workspace folder names with the project name or your own text, e.g. orca-otter. Branch names stay the same.'
  )

  return (
    <SearchableSetting
      id={GENERAL_SETTING_ANCHORS.folderPrefix}
      title={t('settings.general.folder.prefix.title', 'Folder name prefix')}
      description={description}
      keywords={['prefix', 'folder name', 'worktree name', 'project name', 'sibling']}
      className="space-y-3 py-3"
    >
      <div className="space-y-0.5">
        <p id={labelId} className="text-sm font-medium">
          {t('settings.general.folder.prefix.title', 'Folder name prefix')}
        </p>
        <p className="text-xs text-muted-foreground">
          {unsupported ? getHostSettingUnsupportedNote(hostLabel, t) : description}
        </p>
      </div>
      <SettingsSegmentedControl<WorktreeFolderPrefixStrategy>
        value={value}
        onChange={(next) => void strategy.update(next)}
        ariaLabelledBy={labelId}
        options={[
          {
            value: 'none',
            label: t('settings.general.folder.prefix.none', 'None'),
            disabled: !ready
          },
          {
            value: 'project-name',
            label: t('settings.general.folder.prefix.projectName', 'Project name'),
            disabled: !ready
          },
          {
            value: 'custom',
            label: t('settings.general.folder.prefix.custom', 'Custom'),
            disabled: !ready
          }
        ]}
      />
      {value === 'custom' ? (
        <DebouncedSettingsTextInput
          // Remount per host so unmount flushes a pending draft to the host it was typed for.
          key={runtimeTargetEnvironmentId(hostScope.target) ?? 'local'}
          aria-labelledby={labelId}
          value={custom.setting.state === 'ready' ? custom.setting.value : ''}
          commit={(next) => void custom.update(next)}
          placeholder={t('settings.general.folder.prefix.customPlaceholder', 'e.g. wt')}
          spellCheck={false}
          readOnly={!ready}
          className="max-w-xs"
        />
      ) : null}
    </SearchableSetting>
  )
}
