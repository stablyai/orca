import { Checkbox } from '../../ui/checkbox'
import { useTranslate } from '@/i18n/use-translate'
import { SettingsRow, SettingsSwitchRow } from '../form-controls/SettingsFormControls'
import { SettingsGroup } from '../section-layout/SettingsGroup'
import { SearchableSetting } from '../section-layout/SearchableSetting'
import { getWorkspaceCleanupSettingsSearchParts } from './workspace-cleanup-settings-search'

/** What cleanup never removes, and whether ignored files also keep a workspace. */
export function WorkspaceCleanupProtectionSection({
  keepIgnoredFiles,
  disabled,
  bodyClassName,
  forceVisible,
  onToggleKeepIgnoredFiles,
  discardLocalChanges = false,
  supportsDiscardLocalChanges = false,
  onToggleDiscardLocalChanges
}: {
  keepIgnoredFiles: boolean
  disabled: boolean
  forceVisible?: boolean
  bodyClassName?: string
  onToggleKeepIgnoredFiles: () => void
  discardLocalChanges?: boolean
  supportsDiscardLocalChanges?: boolean
  onToggleDiscardLocalChanges?: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const search = getWorkspaceCleanupSettingsSearchParts()
  return (
    <SettingsGroup
      title={t('components.settings.workspaceCleanup.protection.title', 'Protection')}
      bodyClassName={bodyClassName}
    >
      <SettingsRow
        label={t('components.settings.workspaceCleanup.protection.alwaysKeptLabel', 'Always kept')}
        description={t(
          'components.settings.workspaceCleanup.protection.alwaysKeptCore',
          'Pinned workspaces, running agents or terminals, and unsaved editor changes are always protected. Uncommitted files and unpushed commits also protect a workspace unless discarding abandoned local changes is enabled.'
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
      {supportsDiscardLocalChanges ? (
        <SearchableSetting {...search.discardLocalChanges}>
          <SettingsRow
            label={search.discardLocalChanges.title}
            description={search.discardLocalChanges.description}
            control={
              <Checkbox
                aria-label={search.discardLocalChanges.title}
                checked={discardLocalChanges}
                disabled={disabled}
                onCheckedChange={onToggleDiscardLocalChanges}
              />
            }
          />
        </SearchableSetting>
      ) : null}
    </SettingsGroup>
  )
}
