import { useMemo } from 'react'
import type { Repo } from '../../../../../shared/repository/repo-types'
import { getRepoExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import { taskSourceRuntimeTarget } from '@/lib/work-items/task-source-runtime-target'
import { useTranslate } from '@/i18n/use-translate'
import { NotionMappingEditor } from '../notion/NotionMappingEditor'
import { useNotionConnection } from '../notion/use-notion-connection'
import { SearchableSetting } from '../section-layout/SearchableSetting'
import { searchKeywords } from '../search/settings-search-keywords'

export function RepositoryNotionSection({
  repo,
  forceVisible
}: {
  repo: Repo
  forceVisible?: boolean
}): React.JSX.Element {
  const t = useTranslate()
  const hostId = getRepoExecutionHostId(repo)
  const target = useMemo(() => taskSourceRuntimeTarget({ hostId }), [hostId])
  const { checking, status } = useNotionConnection(target)
  const label = t('components.RepositoryNotionSection.title', 'Notion database')
  return (
    <SearchableSetting
      title={label}
      description={t(
        'components.RepositoryNotionSection.description',
        'Notion database and field mapping for this project. Overrides the workspace default.'
      )}
      keywords={searchKeywords(
        [
          { key: 'components.RepositoryNotionSection.keywordNotion', fallback: 'notion' },
          repo.displayName
        ],
        t
      )}
      forceVisible={forceVisible}
      className="space-y-2 py-3"
    >
      <p className="text-sm font-semibold">{label}</p>
      {status.connected ? (
        <NotionMappingEditor
          key={repo.id}
          target={target}
          repoId={repo.id}
          emptyLabel={t('components.RepositoryNotionSection.inherit', 'Use workspace default')}
        />
      ) : checking ? null : (
        <p className="text-xs text-muted-foreground">
          {t(
            'components.RepositoryNotionSection.connect',
            'Connect Notion in Tasks settings to choose a database.'
          )}
        </p>
      )}
    </SearchableSetting>
  )
}
