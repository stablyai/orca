import { useAppStore } from '../../../store/index'
import { SearchableSetting } from '../section-layout/SearchableSetting'
import { SettingsGroup } from '../section-layout/SettingsGroup'
import { matchesSettingsSearch } from '../search/settings-search'
import { GitHubRateLimitPanel } from '../../github/github-rate-limit-display'
import { GitLabRateLimitPanel } from '../../gitlab/gitlab-rate-limit-display'
import { useTranslate } from '@/i18n/use-translate'
import type { SettingsHostScope } from '../host-scope/settings-host-scope'
import type { GlobalSettings } from '../../../../../shared/settings/global-settings-types'
import { PRAutoRefreshSetting } from './PRAutoRefreshSetting'
import { prAutoRefreshMatchesSearch } from './pr-auto-refresh-search'
import { getGitProviderApiBudgetEntriesByKey } from './git-provider-api-budget-search'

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
  const storeSearchQuery = useAppStore((s) => s.settingsSearchQuery)
  const searchQuery = settingsSearchQuery ?? storeSearchQuery

  const visibleSections = [
    prAutoRefreshMatchesSearch(searchQuery, t) ? (
      <PRAutoRefreshSetting
        key="pr-auto-refresh"
        hostScope={hostScope}
        settings={settings}
        updateSettings={updateSettings}
      />
    ) : null,
    matchesSettingsSearch(searchQuery, {
      title: t('auto.components.settings.GitPane.fdbcd676b0', 'GitHub API budget'),
      description: t(
        'auto.components.settings.GitPane.aa204f185f',
        'Current GitHub CLI REST, Search, and GraphQL rate limits.'
      ),
      keywords: getGitProviderApiBudgetEntriesByKey().githubApiBudget.keywords
    }) ? (
      <SearchableSetting
        key="github-api-budget"
        title={t('auto.components.settings.GitPane.fdbcd676b0', 'GitHub API budget')}
        description={t(
          'auto.components.settings.GitPane.aa204f185f',
          'Current GitHub CLI REST, Search, and GraphQL rate limits.'
        )}
        keywords={getGitProviderApiBudgetEntriesByKey().githubApiBudget.keywords}
        className="space-y-3 py-3"
      >
        <GitHubRateLimitPanel target={target} />
      </SearchableSetting>
    ) : null,
    matchesSettingsSearch(searchQuery, {
      title: t('auto.components.settings.GitPane.f2765fbbf6', 'GitLab API budget'),
      description: t(
        'auto.components.settings.GitPane.c4f610d057',
        'Current GitLab CLI REST rate-limit headers when available.'
      ),
      keywords: getGitProviderApiBudgetEntriesByKey().gitlabApiBudget.keywords
    }) ? (
      <SearchableSetting
        key="gitlab-api-budget"
        title={t('auto.components.settings.GitPane.f2765fbbf6', 'GitLab API budget')}
        description={t(
          'auto.components.settings.GitPane.c4f610d057',
          'Current GitLab CLI REST rate-limit headers when available.'
        )}
        keywords={getGitProviderApiBudgetEntriesByKey().gitlabApiBudget.keywords}
        className="space-y-3 py-3"
      >
        <GitLabRateLimitPanel target={target} />
      </SearchableSetting>
    ) : null
  ].filter(Boolean)

  if (visibleSections.length === 0) {
    return null
  }

  // Put diagnostic budgets after everyday Git/AI controls.
  return <SettingsGroup>{visibleSections}</SettingsGroup>
}
