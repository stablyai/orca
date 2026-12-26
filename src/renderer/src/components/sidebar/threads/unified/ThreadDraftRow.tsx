import { SquarePen } from 'lucide-react'
import { RepoMark } from '@/components/repo/RepoMark'
import { useRepoMap } from '@/store/repos/use-repository-catalog'
import type { StartPageState } from '@/store/slices/ui/start-page-state'
import type { UnifiedSidebarView } from '../../../../../../shared/settings/unified-sidebar-view'
import { StartPageDraftRow } from '../../worktree-list/rows/StartPageDraftRow'

/** A draft on the thread rows' columns, so its text starts where their titles do. */
export function ThreadDraftRow({
  page,
  view
}: {
  page: StartPageState
  view: UnifiedSidebarView
}): React.JSX.Element {
  const repo = useRepoMap().get(page.draft.repoId ?? '')
  const pen = <SquarePen className="size-3" />
  return (
    <div className="pb-0.5">
      <StartPageDraftRow
        page={page}
        columns={{
          state: view.status ? pen : undefined,
          mark:
            view.threadGroupBy === 'none' && view.threadRows === 'compact' ? (
              repo ? (
                <RepoMark repo={repo} />
              ) : null
            ) : undefined,
          agent: view.agentIcon ? (view.status ? null : pen) : undefined
        }}
      />
    </div>
  )
}
