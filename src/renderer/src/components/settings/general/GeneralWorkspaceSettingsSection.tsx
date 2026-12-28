import { GENERAL_SETTING_ANCHORS } from './general-setting-anchors'
import { getGeneralWorkspaceSettingKeywords } from './general-search'
import type { GeneralSubPage } from './general-sub-pages'
import type React from 'react'
import { getRuntimeTargetHostId } from '@/runtime/rpc/targets/runtime-client-target'
import type { GlobalSettings } from '../../../../../shared/settings/global-settings-types'
import { OpenInMenuEditor, type useOpenInMenuDraft } from './OpenInMenuSetting'
import { SearchableSetting } from '../section-layout/SearchableSetting'
import { FileClickAppDropdown } from './OpenInAppDropdown'
import { SettingsRow, SettingsSwitchRow } from '../form-controls/SettingsFormControls'
import { WorkspaceDirectorySetting } from './WorkspaceDirectorySetting'
import { useTranslate } from '@/i18n/use-translate'
import { GlobalWorktreeVisibilitySourcesSetting } from './GlobalWorktreeVisibilitySourcesSetting'
import { GLOBAL_WORKTREE_VISIBILITY_SETTINGS_TARGET_ID } from '@/components/settings/navigation/settings-navigation-types'
import { SettingsGroup } from '../section-layout/SettingsGroup'
import type { SettingsHostScope } from '@/runtime/hosts/selection/settings-host-scope'
import { LOCAL_SETTINGS_HOST_SCOPE } from '@/runtime/hosts/selection/settings-host-scope'
import {
  getHostSettingUnsupportedNote,
  getHostSettingUpdateFailedMessage,
  useHostSetting,
  useSettingsHostLabel
} from '../host-scope/use-host-setting'

type GeneralWorkspaceSettingsSectionProps = {
  openInDraft: ReturnType<typeof useOpenInMenuDraft>
  page: GeneralSubPage
  settings: GlobalSettings
  updateSettings: (updates: Partial<GlobalSettings>) => void
  /** The host whose workspace creates read Folder per project. */
  hostScope?: SettingsHostScope
}

/** The host that creates a workspace decides its folder layout, so this reads and writes that host. */
export function useNestWorkspacesSetting(
  hostScope: SettingsHostScope,
  settings: GlobalSettings,
  updateSettings: (updates: Partial<GlobalSettings>) => void | Promise<void>
): ReturnType<typeof useHostSetting<'nestWorkspaces'>> {
  const t = useTranslate()
  const hostLabel = useSettingsHostLabel(hostScope.target)
  return useHostSetting({
    owner: hostScope.target,
    settingKey: 'nestWorkspaces',
    localSettings: settings,
    updateLocalSettings: updateSettings,
    updateFailedMessage: getHostSettingUpdateFailedMessage(hostLabel, t)
  })
}

export function GeneralWorkspaceSettingsSection({
  page,
  openInDraft,
  settings,
  updateSettings,
  hostScope = LOCAL_SETTINGS_HOST_SCOPE
}: GeneralWorkspaceSettingsSectionProps): React.JSX.Element {
  const t = useTranslate()
  const hostLabel = useSettingsHostLabel(hostScope.target)
  const nestWorkspaces = useNestWorkspacesSetting(hostScope, settings, updateSettings)
  const nested = nestWorkspaces.setting.state === 'ready' && nestWorkspaces.setting.value
  return (
    <SettingsGroup>
      {page === 'folder' ? (
        <div>
          <WorkspaceDirectorySetting
            settings={settings}
            updateSettings={updateSettings}
            hostScope={hostScope}
          />
          <SearchableSetting
            id={GENERAL_SETTING_ANCHORS.nesting}
            title={t('settings.general.folder.perProject', 'Folder per project')}
            description={t(
              'auto.components.settings.GeneralWorkspaceSettingsSection.4fbf910ded',
              'Create workspaces inside a repo-named subfolder.'
            )}
            keywords={getGeneralWorkspaceSettingKeywords(GENERAL_SETTING_ANCHORS.nesting)}
          >
            <SettingsSwitchRow
              label={t('settings.general.folder.perProject', 'Folder per project')}
              description={
                nestWorkspaces.setting.state === 'unsupported'
                  ? getHostSettingUnsupportedNote(hostLabel, t)
                  : t(
                      'auto.components.settings.GeneralWorkspaceSettingsSection.4fbf910ded',
                      'Create workspaces inside a repo-named subfolder.'
                    )
              }
              checked={nested}
              disabled={nestWorkspaces.setting.state !== 'ready' || !hostScope.available}
              onChange={() => void nestWorkspaces.update(!nested)}
            />
          </SearchableSetting>
        </div>
      ) : page === 'worktrees' ? (
        <div
          data-settings-section={GLOBAL_WORKTREE_VISIBILITY_SETTINGS_TARGET_ID}
          className="scroll-mt-6"
        >
          <SearchableSetting
            id={GENERAL_SETTING_ANCHORS.worktrees}
            title={t(
              'auto.components.settings.GeneralWorkspaceSettingsSection.externalWorktrees',
              'External worktrees'
            )}
            description={t(
              'auto.components.settings.GeneralWorkspaceSettingsSection.externalWorktreesDescription',
              'Choose which worktrees created outside Orca appear on this host.'
            )}
            className="py-3"
            keywords={getGeneralWorkspaceSettingKeywords(GENERAL_SETTING_ANCHORS.worktrees)}
          >
            <GlobalWorktreeVisibilitySourcesSetting
              key={getRuntimeTargetHostId(hostScope.target)}
              hostScope={hostScope}
            />
          </SearchableSetting>
        </div>
      ) : (
        <div data-settings-section="general-open-in-apps" className="scroll-mt-6">
          <SearchableSetting
            id={GENERAL_SETTING_ANCHORS.openIn}
            title={t(
              'auto.components.settings.GeneralWorkspaceSettingsSection.ad65d146f6',
              'Open in apps'
            )}
            description={t(
              'auto.components.settings.GeneralWorkspaceSettingsSection.3d538a98f7',
              'Choose apps for the workspace’s Open in menu.'
            )}
            keywords={getGeneralWorkspaceSettingKeywords(GENERAL_SETTING_ANCHORS.openIn)}
            className="space-y-3 py-3"
          >
            <SettingsRow
              label={t('settings.openIn.leftClick', 'Left-click in File Explorer')}
              description={t(
                'settings.openIn.leftClickHelp',
                'Choose which app opens files on a single click.'
              )}
              control={
                <FileClickAppDropdown
                  settings={settings}
                  onChange={(id) => updateSettings({ fileExplorerOpenInApplicationId: id })}
                />
              }
            />
            <OpenInMenuEditor
              draftOwner={openInDraft}
              applications={settings.openInApplications}
              updateSettings={updateSettings}
            />
          </SearchableSetting>
        </div>
      )}
    </SettingsGroup>
  )
}
