import { Button } from '@/components/ui/button'
import { chooseRepoLocation, canRelocateRepo } from '@/components/repo/relocation/repo-relocation'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import type { Repo } from '../../../../../shared/repository/repo-types'
import { SearchableSetting } from '../section-layout/SearchableSetting'
import type { SettingsSearchEntry } from '../search/settings-search'

export function getRepoLocationEntry(repo: Repo, t: Translate): SettingsSearchEntry | undefined {
  return canRelocateRepo(repo)
    ? {
        title: t('repoLocation.title', 'Project location'),
        description: repo.path,
        keywords: [
          repo.displayName,
          t('repoLocation.change', 'Change location…'),
          t('repoLocation.locate', 'Locate folder…')
        ]
      }
    : undefined
}

export function RepositoryLocationRow({
  repo,
  forceVisible
}: {
  repo: Repo
  forceVisible: boolean
}): React.JSX.Element | null {
  const t = useTranslate()
  const entry = getRepoLocationEntry(repo, t)
  if (!entry) {
    return null
  }
  return (
    <SearchableSetting
      {...entry}
      forceVisible={forceVisible}
      className="flex items-center justify-between gap-4 py-3"
    >
      <div className="min-w-0 space-y-1">
        <p className="text-sm">{entry.title}</p>
        <p className="font-mono text-xs wrap-anywhere text-muted-foreground" dir="auto">
          {repo.path}
        </p>
      </div>
      <Button size="sm" variant="outline" onClick={() => void chooseRepoLocation(repo)}>
        {t('repoLocation.change', 'Change location…')}
      </Button>
    </SearchableSetting>
  )
}
