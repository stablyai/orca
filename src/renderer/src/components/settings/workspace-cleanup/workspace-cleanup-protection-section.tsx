import type { WorkspaceCleanupRules } from '../../../../../shared/workspace-cleanup/workspace-cleanup-policy'
import type { WorkspaceCleanupRuleChangeRequest } from './workspace-cleanup-rule-change-dialog'
import { useTranslate } from '@/i18n/use-translate'
import { SettingsRow, SettingsSwitchRow } from '../form-controls/SettingsFormControls'
import { SettingsGroup } from '../section-layout/SettingsGroup'
import { SearchableSetting } from '../section-layout/SearchableSetting'
import { useWorkspaceCleanupSettingsSearchParts } from './workspace-cleanup-settings-search'

/** What cleanup never removes, and whether ignored files also keep a workspace. */
export function WorkspaceCleanupProtectionSection({
  rules,
  disabled,
  bodyClassName,
  forceVisible,
  supportsHiddenExternal,
  onChangeRules
}: {
  rules: WorkspaceCleanupRules
  disabled: boolean
  bodyClassName?: string
  forceVisible?: boolean
  supportsHiddenExternal: boolean
  onChangeRules: (
    change: (rules: WorkspaceCleanupRules) => WorkspaceCleanupRules,
    request: Omit<WorkspaceCleanupRuleChangeRequest, 'rows'> | null
  ) => Promise<unknown>
}): React.JSX.Element {
  const t = useTranslate()
  const search = useWorkspaceCleanupSettingsSearchParts()
  const keepIgnoredFiles = rules.keepWhen === 'any-local-files'
  const includeHidden = rules.includeHiddenExternalWorktrees === true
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
          onChange={() =>
            void onChangeRules(
              (latest) => ({
                ...latest,
                keepWhen: keepIgnoredFiles ? 'uncommitted' : 'any-local-files'
              }),
              keepIgnoredFiles
                ? { kind: 'disable-ignored-files', ruleTitle: search.keepIgnoredFiles.title }
                : null
            )
          }
        />
      </SearchableSetting>
      {supportsHiddenExternal && (
        <SearchableSetting {...search.includeHiddenWorktrees} forceVisible={forceVisible}>
          <SettingsSwitchRow
            label={search.includeHiddenWorktrees.title}
            description={search.includeHiddenWorktrees.description}
            checked={includeHidden}
            disabled={disabled}
            onChange={() =>
              void onChangeRules(
                (latest) => ({ ...latest, includeHiddenExternalWorktrees: !includeHidden }),
                includeHidden
                  ? null
                  : {
                      kind: 'include-hidden-worktrees',
                      ruleTitle: search.includeHiddenWorktrees.title
                    }
              )
            }
          />
        </SearchableSetting>
      )}
    </SettingsGroup>
  )
}
