import type { GlobalSettings } from '../../../../../shared/settings/global-settings-types'
import type { SourceControlGroupOrder } from '../../../../../shared/ui-chrome/ui-chrome-types'
import type { SourceControlAiSettingsPatch } from '../../../../../shared/source-control/ai/settings/source-control-ai-settings-types'
import { normalizeSourceControlGroupOrder } from '../../../../../shared/source-control/listing/source-control-group-order'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import {
  GITHUB_PR_MERGE_METHODS,
  mapGitHubDefaultMergeMethod
} from '#shared/github/pull-requests/merge/pull-request-merge-methods'
import { getPullRequestMergeMethodLabel } from '@/components/github/pull-request-confirmation-copy'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from '@/components/ui/select'

import { SearchableSetting } from '../section-layout/SearchableSetting'
import { SettingsGroup } from '../section-layout/SettingsGroup'
import { BranchPrefixSetting } from './BranchPrefixSetting'
import type { SettingsHostScope } from '@/runtime/hosts/selection/settings-host-scope'
import { runtimeTargetEnvironmentId } from '@/runtime/rpc/targets/runtime-client-target'
import { matchesSettingsSearch } from '../search/settings-search'
import { AutoRenameBranchFromWorkSetting } from './AutoRenameBranchFromWorkSetting'
import { JiraIssueKeyCasingSetting } from '../tasks/JiraIssueKeyCasingSetting'
import {
  CompareAgainstUpstreamSetting,
  compareAgainstUpstreamMatchesSearch
} from './CompareAgainstUpstreamSetting'
import { getAutoRenameBranchSearchEntries } from './auto-rename-branch-search'
import {
  getBranchPrefixSearchEntry,
  getGitHubMergeMethodSearchEntry,
  getJiraIssueKeyCasingSearchEntry,
  getKeepLocalMainUpToDateSearchEntry,
  getSourceControlGroupOrderSearchEntry
} from './git-search'
import { KeepLocalMainUpToDateSetting } from './KeepLocalMainUpToDateSetting'
import { useTranslate } from '@/i18n/use-translate'
import { useUiLanguageRevision } from '@/i18n/use-ui-language-revision'
import { SettingsRow, SettingsSegmentedControl } from '../form-controls/SettingsFormControls'

export function shouldShowAutoRenameBranchSetting(
  searchQuery: string,
  hasUnsavedBranchPromptChanges: boolean
): boolean {
  return (
    hasUnsavedBranchPromptChanges ||
    matchesSettingsSearch(searchQuery, getAutoRenameBranchSearchEntries())
  )
}

type GitPaneProps = {
  settings: GlobalSettings
  updateSettings: (updates: Partial<GlobalSettings>) => void | Promise<void>
  writeSourceControlAiSettings: (patch: SourceControlAiSettingsPatch) => Promise<void>
  displayedGitUsername: string
  /** The host whose workspace creates read the branch rows. */
  hostScope: SettingsHostScope
  hasUnsavedBranchPromptChanges?: boolean
  onBranchPromptDirtyChange?: (dirty: boolean) => void
  branchPromptDiscardSignal?: number
  settingsSearchQuery?: string
}

export function SourceControlGroupOrderSetting({
  settings,
  updateSettings
}: {
  settings: GlobalSettings
  updateSettings: (updates: Partial<GlobalSettings>) => void | Promise<void>
}): React.JSX.Element {
  const t = useTranslate()
  const value = normalizeSourceControlGroupOrder(settings.sourceControlGroupOrder)
  const title = t('auto.components.settings.GitPane.53a0daed73', 'Source control group order')
  const description = t(
    'auto.components.settings.GitPane.sourceControlGroupOrderDescription',
    'Choose whether Staged Changes or Changes appear first in Source Control.'
  )

  return (
    <SearchableSetting
      title={title}
      description={description}
      keywords={getSourceControlGroupOrderSearchEntry().keywords}
      className="max-w-none"
    >
      <SettingsRow
        label={title}
        description={description}
        alignTop
        control={
          <SettingsSegmentedControl<SourceControlGroupOrder>
            value={value}
            onChange={(nextValue) => {
              if (nextValue !== value) {
                void updateSettings({ sourceControlGroupOrder: nextValue })
              }
            }}
            ariaLabel={title}
            size="sm"
            options={[
              {
                value: 'changes-first',
                label: t('auto.components.settings.GitPane.changesFirst', 'Changes first')
              },
              {
                value: 'staged-first',
                label: t('auto.components.settings.GitPane.stagedFirst', 'Staged first')
              }
            ]}
          />
        }
      />
    </SearchableSetting>
  )
}

function GitHubMergeMethodSetting({
  settings,
  updateSettings
}: Pick<GitPaneProps, 'settings' | 'updateSettings'>): React.JSX.Element {
  const t = useTranslate()
  const entry = getGitHubMergeMethodSearchEntry()
  return (
    <SearchableSetting {...entry} className="max-w-none">
      <SettingsRow
        setting="githubMergeMethod"
        label={entry.title}
        description={entry.description}
        control={
          <Select
            value={settings.githubMergeMethod ?? 'github'}
            onValueChange={(value) => {
              void updateSettings({
                githubMergeMethod: mapGitHubDefaultMergeMethod(value) ?? 'github'
              })
            }}
          >
            <SelectTrigger aria-label={entry.title} size="sm">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="github">
                {t('settings.git.followGitHub', 'Follow GitHub')}
              </SelectItem>
              {GITHUB_PR_MERGE_METHODS.map((method) => (
                <SelectItem key={method} value={method}>
                  {getPullRequestMergeMethodLabel(method, t)}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        }
      />
    </SearchableSetting>
  )
}

export function GitPane({
  settings,
  updateSettings,
  writeSourceControlAiSettings,
  displayedGitUsername,
  hostScope,
  hasUnsavedBranchPromptChanges = false,
  onBranchPromptDirtyChange,
  branchPromptDiscardSignal,
  settingsSearchQuery
}: GitPaneProps): React.JSX.Element | null {
  useUiLanguageRevision()
  const storeSearchQuery = useAppStoreKey('settingsSearchQuery')
  const searchQuery = settingsSearchQuery ?? storeSearchQuery

  const visibleSections = [
    matchesSettingsSearch(searchQuery, getBranchPrefixSearchEntry()) ? (
      <BranchPrefixSetting
        // A fresh row per host, so one host's unsaved draft never shows on another.
        key={`branch-prefix:${runtimeTargetEnvironmentId(hostScope.target) ?? 'local'}`}
        hostScope={hostScope}
        settings={settings}
        updateSettings={updateSettings}
        displayedGitUsername={displayedGitUsername}
      />
    ) : null,
    matchesSettingsSearch(searchQuery, getJiraIssueKeyCasingSearchEntry()) ? (
      <JiraIssueKeyCasingSetting
        key="jira-issue-key-casing"
        settings={settings}
        updateSettings={updateSettings}
      />
    ) : null,
    matchesSettingsSearch(searchQuery, getKeepLocalMainUpToDateSearchEntry()) ? (
      <KeepLocalMainUpToDateSetting
        key={`refresh-base-ref:${runtimeTargetEnvironmentId(hostScope.target) ?? 'local'}`}
        hostScope={hostScope}
        settings={settings}
        updateSettings={updateSettings}
      />
    ) : null,
    matchesSettingsSearch(searchQuery, getSourceControlGroupOrderSearchEntry()) ? (
      <SourceControlGroupOrderSetting
        key="source-control-group-order"
        settings={settings}
        updateSettings={updateSettings}
      />
    ) : null,
    compareAgainstUpstreamMatchesSearch(searchQuery) ? (
      <CompareAgainstUpstreamSetting
        key="compare-against-upstream"
        settings={settings}
        updateSettings={updateSettings}
      />
    ) : null,
    matchesSettingsSearch(searchQuery, getGitHubMergeMethodSearchEntry()) ? (
      <GitHubMergeMethodSetting
        key="github-merge-method"
        settings={settings}
        updateSettings={updateSettings}
      />
    ) : null,
    shouldShowAutoRenameBranchSetting(searchQuery, hasUnsavedBranchPromptChanges) ? (
      <AutoRenameBranchFromWorkSetting
        key="auto-rename-branch-from-work"
        settings={settings}
        updateSettings={updateSettings}
        writeSourceControlAiSettings={writeSourceControlAiSettings}
        forceVisible={hasUnsavedBranchPromptChanges}
        onBranchPromptDirtyChange={onBranchPromptDirtyChange}
        branchPromptDiscardSignal={branchPromptDiscardSignal}
        settingsSearchQuery={searchQuery}
      />
    ) : null
  ].filter(Boolean)

  if (visibleSections.length === 0) {
    return null
  }

  return <SettingsGroup>{visibleSections}</SettingsGroup>
}
