import { useTranslate } from '@/i18n/use-translate'
import { useReposInSpace } from '@/lib/spaces/space-scope'
import type { Repo } from '#shared/repository/repo-types'

export function NoThreadsNote({ repos }: { repos: readonly Repo[] }): React.JSX.Element {
  const t = useTranslate()
  const emptySpace = useReposInSpace(repos).length === 0 && repos.length > 0
  return (
    <p className="py-1.5 pr-4 pl-3 text-[11px] text-muted-foreground">
      {emptySpace
        ? t(
            'sidebar.spaces.empty',
            'No projects in this Space. To move one here, open its menu in another Space.'
          )
        : t('threads.none', 'No threads yet. Start an agent in a workspace to see it here.')}
    </p>
  )
}
