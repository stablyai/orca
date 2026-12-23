import type { GlobalSettings } from '../../../../../shared/settings/global-settings-types'
import { translate } from '@/i18n/i18n'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import { SearchableSetting } from '../section-layout/SearchableSetting'
import { SettingsRow, SettingsSegmentedControl } from '../form-controls/SettingsFormControls'
import { matchesSettingsSearch } from '../search/settings-search'
import { getDefaultCompareBaseSearchEntry } from './git-search'

type SourceControlCompareBasePolicy = 'repository-default' | 'branch-upstream'

function getCompareAgainstUpstreamTitle(t: Translate = translate): string {
  return t('auto.components.settings.GitPane.074f7aa0d6', 'Default comparison base')
}

function getCompareAgainstUpstreamDescription(t: Translate = translate): string {
  return t(
    'auto.components.settings.GitPane.compareAgainstUpstreamDescription',
    'Compare commits against the repository default or the branch’s upstream. If there’s no upstream, use the repository default. Override per worktree in Git. PR and rebase targets stay unchanged.'
  )
}

export function compareAgainstUpstreamMatchesSearch(searchQuery: string): boolean {
  return matchesSettingsSearch(searchQuery, getDefaultCompareBaseSearchEntry())
}

export function CompareAgainstUpstreamSetting({
  settings,
  updateSettings
}: {
  settings: GlobalSettings
  updateSettings: (updates: Partial<GlobalSettings>) => void | Promise<void>
}): React.JSX.Element {
  const t = useTranslate()
  const title = getCompareAgainstUpstreamTitle(t)
  const description = getCompareAgainstUpstreamDescription(t)
  const value: SourceControlCompareBasePolicy = settings.sourceControlCompareAgainstUpstream
    ? 'branch-upstream'
    : 'repository-default'

  return (
    <SearchableSetting
      title={title}
      description={description}
      keywords={getDefaultCompareBaseSearchEntry().keywords}
      className="max-w-none"
    >
      <SettingsRow
        label={title}
        description={description}
        alignTop
        control={
          <SettingsSegmentedControl<SourceControlCompareBasePolicy>
            value={value}
            onChange={(nextValue) => {
              if (nextValue !== value) {
                void updateSettings({
                  sourceControlCompareAgainstUpstream: nextValue === 'branch-upstream'
                })
              }
            }}
            ariaLabel={title}
            size="sm"
            options={[
              {
                value: 'repository-default',
                label: t(
                  'auto.components.settings.GitPane.compareBaseRepositoryDefault',
                  'Repository default'
                )
              },
              {
                value: 'branch-upstream',
                label: t(
                  'auto.components.settings.GitPane.compareBaseBranchUpstream',
                  'Branch upstream'
                )
              }
            ]}
          />
        }
      />
    </SearchableSetting>
  )
}
