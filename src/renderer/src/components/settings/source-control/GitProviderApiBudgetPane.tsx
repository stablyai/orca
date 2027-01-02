import { useAppStoreKey } from '@/store/use-app-store-keys'
import { SearchableSetting } from '../section-layout/SearchableSetting'
import { SettingsGroup } from '../section-layout/SettingsGroup'
import { matchesSettingsSearch } from '../search/settings-search'
import { GitHubRateLimitPanel } from '../../github/github-rate-limit-display'
import { GitLabRateLimitPanel } from '../../gitlab/gitlab-rate-limit-display'
import { useTranslate } from '@/i18n/use-translate'
import type { SettingsHostScope } from '@/runtime/hosts/selection/settings-host-scope'
import { runtimeTargetEnvironmentId } from '@/runtime/rpc/targets/runtime-client-target'
import type { GlobalSettings } from '#shared/settings/global-settings-types'
import { PRAutoRefreshSetting } from './PRAutoRefreshSetting'
import { prAutoRefreshMatchesSearch } from './pr-auto-refresh-search'
import { GitHubMergeQueueSetting } from './GitHubMergeQueueSetting'
import { getGitHubMergeQueueSearchEntry } from './github-merge-queue-search'
import {
  getGitHubApiBudgetSearchEntry,
  getGitLabApiBudgetSearchEntry
} from './git-provider-api-budget-search'

type GitProviderApiBudgetPaneProps = {
  settingsSearchQuery?: string
  /** The host chosen at the top of Settings; budgets come from that host's CLI. */
  hostScope: SettingsHostScope
  settings: GlobalSettings
  updateSettings: (updates: Partial<GlobalSettings>) => void | Promise<void>
}

export function GitProviderApiBudgetPane({
  settingsSearchQuery,
  hostScope,
  settings,
  updateSettings
}: GitProviderApiBudgetPaneProps): React.JSX.Element | null {
  const t = useTranslate()
  const target = hostScope.target
  const hostKey = runtimeTargetEnvironmentId(target) ?? 'local'
  const storeSearchQuery = useAppStoreKey('settingsSearchQuery')
  const searchQuery = settingsSearchQuery ?? storeSearchQuery
  const githubApiBudgetSearchEntry = getGitHubApiBudgetSearchEntry()
  const gitlabApiBudgetSearchEntry = getGitLabApiBudgetSearchEntry()

  const visibleSections = [
    prAutoRefreshMatchesSearch(searchQuery, t) ? (
      <PRAutoRefreshSetting
        key="pr-auto-refresh"
        hostScope={hostScope}
        settings={settings}
        updateSettings={updateSettings}
      />
    ) : null,
    matchesSettingsSearch(searchQuery, getGitHubMergeQueueSearchEntry(t)) ? (
      <GitHubMergeQueueSetting
        key="github-merge-queue"
        settings={settings}
        updateSettings={updateSettings}
      />
    ) : null,
    matchesSettingsSearch(searchQuery, githubApiBudgetSearchEntry) ? (
      <SearchableSetting
        key="github-api-budget"
        title={t('auto.components.settings.GitPane.fdbcd676b0', 'GitHub API budget')}
        description={t(
          'auto.components.settings.GitPane.aa204f185f',
          'Current GitHub CLI REST, Search, and GraphQL rate limits.'
        )}
        keywords={githubApiBudgetSearchEntry.keywords}
        className="space-y-3 py-3"
      >
        <GitHubRateLimitPanel key={hostKey} target={target} />
      </SearchableSetting>
    ) : null,
    matchesSettingsSearch(searchQuery, gitlabApiBudgetSearchEntry) ? (
      <SearchableSetting
        key="gitlab-api-budget"
        title={t('auto.components.settings.GitPane.f2765fbbf6', 'GitLab API budget')}
        description={t(
          'auto.components.settings.GitPane.c4f610d057',
          'Current GitLab CLI REST rate-limit headers when available.'
        )}
        keywords={gitlabApiBudgetSearchEntry.keywords}
        className="space-y-3 py-3"
      >
        <GitLabRateLimitPanel key={hostKey} target={target} />
      </SearchableSetting>
    ) : null
  ].filter(Boolean)

  if (visibleSections.length === 0) {
    return null
  }

  // Put diagnostic budgets after everyday Git/AI controls.
  return <SettingsGroup>{visibleSections}</SettingsGroup>
}
