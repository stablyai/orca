import { useTranslate } from '@/i18n/use-translate'
import { SettingsRow, SettingsSwitchRow } from '../form-controls/SettingsFormControls'
import { SettingsGroup } from '../section-layout/SettingsGroup'
import { SearchableSetting } from '../section-layout/SearchableSetting'
import { useWorkspaceCleanupSettingsSearchParts } from './workspace-cleanup-settings-search'

/** What cleanup never removes, and whether ignored files also keep a workspace. */
export function WorkspaceCleanupProtectionSection({
  keepIgnoredFiles,
  disabled,
  forceVisible,
  bodyClassName,
  onToggleKeepIgnoredFiles,
  children
}: {
  keepIgnoredFiles: boolean
  disabled: boolean
  forceVisible?: boolean
  bodyClassName?: string
  onToggleKeepIgnoredFiles: () => void
  /** Host-setting rows that guard what cleanup may delete. */
  children?: React.ReactNode
}): React.JSX.Element {
  const t = useTranslate()
  const search = useWorkspaceCleanupSettingsSearchParts()
  return (
    <SettingsGroup
      title={t('components.settings.workspaceCleanup.protection.title', 'Protection')}
      bodyClassName={bodyClassName}
    >
      <SettingsRow
        label={t('components.settings.workspaceCleanup.protection.alwaysKeptLabel', 'Always kept')}
        description={t(
          'components.settings.workspaceCleanup.protection.alwaysKeptList',
          'Pinned workspaces, running agents or terminals, unsaved editor changes, uncommitted changes, and unpushed commits (bot workspaces on a named branch keep their branch).'
        )}
        control={null}
      />
      <SearchableSetting {...search.keepIgnoredFiles} forceVisible={forceVisible}>
        <SettingsSwitchRow
          label={search.keepIgnoredFiles.title}
          description={search.keepIgnoredFiles.description}
          checked={keepIgnoredFiles}
          disabled={disabled}
          onChange={onToggleKeepIgnoredFiles}
        />
      </SearchableSetting>
      {children}
    </SettingsGroup>
  )
}
