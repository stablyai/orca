import { GENERAL_SETTING_ANCHORS } from './general-setting-anchors'
import { getGeneralSubPageTitle, type GeneralSubPage } from './general-sub-pages'
import type React from 'react'
import { getRuntimeTargetHostId } from '@/runtime/rpc/targets/runtime-client-target'
import type { GlobalSettings } from '../../../../../shared/settings/global-settings-types'
import { OpenInMenuEditor, type useOpenInMenuDraft } from './OpenInMenuSetting'
import { SearchableSetting } from '../section-layout/SearchableSetting'
import { SettingsRow, SettingsSwitchRow } from '../form-controls/SettingsFormControls'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from '@/components/ui/select'
import {
  DELETED_WORKSPACES_LIMIT_OPTIONS,
  resolveDeletedWorkspacesLimit
} from '../../../../../shared/workspace/deleted-workspaces'
import { WorkspaceDirectorySetting } from './WorkspaceDirectorySetting'
import { useTranslate } from '@/i18n/use-translate'
import { GlobalWorktreeVisibilitySourcesSetting } from './GlobalWorktreeVisibilitySourcesSetting'
import { GLOBAL_WORKTREE_VISIBILITY_SETTINGS_TARGET_ID } from '@/components/settings/navigation/settings-navigation-types'
import { SettingsGroup } from '../section-layout/SettingsGroup'
import type { SettingsHostScope } from '../host-scope/settings-host-scope'
import { LOCAL_SETTINGS_HOST_SCOPE } from '../host-scope/settings-host-scope'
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
    <SettingsGroup title={getGeneralSubPageTitle(page, t)}>
      {page === 'folder' ? (
        <div>
          <WorkspaceDirectorySetting settings={settings} updateSettings={updateSettings} />
          <SearchableSetting
            id={GENERAL_SETTING_ANCHORS.nesting}
            title={t('settings.general.folder.perProject', 'Folder per project')}
            description={t(
              'auto.components.settings.GeneralWorkspaceSettingsSection.4fbf910ded',
              'Create workspaces inside a repo-named subfolder.'
            )}
            keywords={[
              'nest',
              'nested',
              'subfolder',
              'directory',
              t(
                'auto.components.settings.GeneralWorkspaceSettingsSection.a8ce626e4b',
                'Nest workspaces'
              )
            ]}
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
              'Choose which worktrees created outside Orca appear by default on this host.'
            )}
            className="py-3"
            keywords={[
              'external',
              'non-Orca',
              'worktree',
              'visibility',
              'sidebar',
              'show',
              'hide',
              'source',
              'location',
              'root',
              'Claude',
              'GSD'
            ]}
          >
            <GlobalWorktreeVisibilitySourcesSetting
              key={getRuntimeTargetHostId(hostScope.target)}
              hostScope={hostScope}
            />
          </SearchableSetting>
          <SearchableSetting
            id={GENERAL_SETTING_ANCHORS.deletedWorkspacesLimit}
            title={t(
              'auto.components.settings.GeneralWorkspaceSettingsSection.deletedWorkspacesLimit',
              'Recently deleted workspaces'
            )}
            description={t(
              'auto.components.settings.GeneralWorkspaceSettingsSection.deletedWorkspacesLimitDescription',
              'Choose how many recently deleted workspaces to keep before permanently removing the oldest.'
            )}
            keywords={['trash', 'deleted', 'recover', 'restore', 'retention', 'history']}
          >
            <SettingsRow
              label={t(
                'auto.components.settings.GeneralWorkspaceSettingsSection.deletedWorkspacesLimit',
                'Recently deleted workspaces'
              )}
              description={t(
                'auto.components.settings.GeneralWorkspaceSettingsSection.deletedWorkspacesLimitDescription',
                'Choose how many recently deleted workspaces to keep before permanently removing the oldest.'
              )}
              control={
                <Select
                  value={String(resolveDeletedWorkspacesLimit(settings.deletedWorkspacesLimit))}
                  onValueChange={(value) => {
                    updateSettings({
                      deletedWorkspacesLimit: resolveDeletedWorkspacesLimit(Number(value))
                    })
                  }}
                >
                  <SelectTrigger className="w-36" aria-label="Recently deleted workspaces limit">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {DELETED_WORKSPACES_LIMIT_OPTIONS.map((option) => (
                      <SelectItem key={option} value={String(option)}>
                        {t(
                          'auto.components.settings.GeneralWorkspaceSettingsSection.deletedWorkspacesLimitOption',
                          'Last {{count}}',
                          { count: option }
                        )}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              }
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
              "Choose apps available from a workspace's Open in menu."
            )}
            keywords={[
              'open in',
              'open menu',
              'editor',
              'launcher',
              'cursor',
              'zed',
              'windsurf',
              'devin',
              'devin desktop',
              'antigravity',
              'command',
              'vscode',
              'finder',
              'file explorer'
            ]}
            className="space-y-3 py-3"
          >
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
