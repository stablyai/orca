import { useAppStore } from '../../../store/index'
import { SearchableSetting } from '../section-layout/SearchableSetting'
import { SettingsGroup } from '../section-layout/SettingsGroup'
import { matchesSettingsSearch } from '../search/settings-search'
import { searchKeywords } from '../search/settings-search-keywords'
import { GitHubRateLimitPanel } from '../../github/github-rate-limit-display'
import { GitLabRateLimitPanel } from '../../gitlab/gitlab-rate-limit-display'
import { useTranslate } from '@/i18n/use-translate'
import type { SettingsHostScope } from '../host-scope/settings-host-scope'
import type { GlobalSettings } from '../../../../../shared/settings/global-settings-types'
import { PRAutoRefreshSetting } from './PRAutoRefreshSetting'
import { prAutoRefreshMatchesSearch } from './pr-auto-refresh-search'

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

  const githubBudgetKeywords = searchKeywords(
    [
      { key: 'auto.components.settings.GitPane.32dca11189', fallback: 'github' },
      { key: 'auto.components.settings.GitPane.895d3f70b8', fallback: 'gh' },
      { key: 'auto.components.settings.GitPane.2cde9044a8', fallback: 'graphql' },
      { key: 'auto.components.settings.GitPane.b9c011fbc2', fallback: 'rate limit' },
      { key: 'auto.components.settings.GitPane.cdd793134e', fallback: 'api budget' }
    ],
    t
  )
  const gitlabBudgetKeywords = searchKeywords(
    [
      { key: 'auto.components.settings.GitPane.8a527d48e3', fallback: 'gitlab' },
      { key: 'auto.components.settings.GitPane.3072428ac7', fallback: 'glab' },
      { key: 'auto.components.settings.GitPane.b9c011fbc2', fallback: 'rate limit' },
      { key: 'auto.components.settings.GitPane.cdd793134e', fallback: 'api budget' }
    ],
    t
  )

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
      keywords: githubBudgetKeywords
    }) ? (
      <SearchableSetting
        key="github-api-budget"
        title={t('auto.components.settings.GitPane.fdbcd676b0', 'GitHub API budget')}
        description={t(
          'auto.components.settings.GitPane.aa204f185f',
          'Current GitHub CLI REST, Search, and GraphQL rate limits.'
        )}
        keywords={githubBudgetKeywords}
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
      keywords: gitlabBudgetKeywords
    }) ? (
      <SearchableSetting
        key="gitlab-api-budget"
        title={t('auto.components.settings.GitPane.f2765fbbf6', 'GitLab API budget')}
        description={t(
          'auto.components.settings.GitPane.c4f610d057',
          'Current GitLab CLI REST rate-limit headers when available.'
        )}
        keywords={gitlabBudgetKeywords}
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
