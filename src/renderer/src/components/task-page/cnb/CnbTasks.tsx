import { useEffect, useState } from 'react'
import { ExternalLink, RefreshCw } from 'lucide-react'
import { useTranslate } from '@/i18n/use-translate'
import { Button } from '@/components/ui/button'
import {
  Select,
  SelectTrigger,
  SelectValue,
  SelectContent,
  SelectItem
} from '@/components/ui/select'
import { RailPageHeader } from '@/components/rail-page/RailPageHeader'
import { RailPageToolbar, RailPageViews } from '@/components/rail-page/RailPageToolbar'
import { RailPageBody, RailPageScroll } from '@/components/rail-page/RailPage'
import { openAppHttpLinkFromAnchor } from '@/lib/browser/navigation/app-http-link-open'
import { TaskPageSourceBar } from '../SourceBar'
import { PaginationBar } from '../PaginationBar'
import type { TaskPageComposerActionsModel } from '../use-task-page-composer-actions'
import {
  CNB_PAGE_SIZE,
  type CnbTaskQuery,
  type CnbTaskPage
} from '../../../../../shared/work-items/cnb-tasks'

export function CnbTasks({ model }: { model: TaskPageComposerActionsModel }): React.JSX.Element {
  const t = useTranslate()
  const { projects } = model.cnbSource
  const [id, setId] = useState(
    model.selectedRepos.find((repo) => projects.some((p) => p.id === repo.id))?.id
  )
  const project = projects.find((p) => p.id === id) ?? projects[0]
  const [kind, setKind] = useState<CnbTaskQuery['kind']>('issues')
  const [state, setState] = useState<CnbTaskQuery['state']>('open')
  const [page, setPage] = useState(0)
  const [revision, refresh] = useState(0)
  const repoId = project.id
  return (
    <>
      <RailPageHeader
        title={t('worktreeJumpPalette.tasksHeader', 'Tasks')}
        close={{
          label: t('auto.components.TaskPage.1a06219d5c', 'Close tasks'),
          onClose: model.closeTaskPage,
          tooltip: t('auto.components.TaskPage.4826fd1ad8', 'Close · Esc')
        }}
        scope={
          <>
            <TaskPageSourceBar model={model} />
            <Select
              value={repoId}
              onValueChange={(next) => {
                setId(next)
                setPage(0)
              }}
            >
              <SelectTrigger
                size="sm"
                className="min-w-0 max-w-72"
                aria-label={t('cnbTasks.repository', 'CNB repository')}
              >
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {projects.map((p) => (
                  <SelectItem key={p.id} value={p.id}>
                    {p.path}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </>
        }
        actions={
          <Button
            variant="ghost"
            size="icon-toolbar"
            aria-label={t('cnbTasks.refresh', 'Refresh')}
            onClick={() => refresh((n) => n + 1)}
          >
            <RefreshCw />
          </Button>
        }
      />
      <RailPageToolbar
        start={
          <RailPageViews<CnbTaskQuery['kind']>
            label={t('cnbTasks.source', 'CNB')}
            value={kind}
            items={[
              { value: 'issues', label: t('cnbTasks.issues', 'Issues') },
              { value: 'pulls', label: t('cnbTasks.pulls', 'Pull requests') }
            ]}
            onValueChange={(next) => {
              setKind(next)
              setPage(0)
            }}
          />
        }
        end={
          <Button
            size="sm"
            variant="outline"
            aria-pressed={state === 'closed'}
            onClick={() => {
              setState(state === 'open' ? 'closed' : 'open')
              setPage(0)
            }}
          >
            {state === 'open' ? t('cnbTasks.open', 'Open') : t('cnbTasks.closed', 'Closed')}
          </Button>
        }
      />
      <RailPageBody>
        <CnbList
          key={JSON.stringify([repoId, project.path, kind, state, page, revision])}
          query={{ repoId, kind, state, page: page + 1 }}
          setPage={setPage}
        />
      </RailPageBody>
    </>
  )
}

function CnbList({
  query,
  setPage
}: {
  query: CnbTaskQuery
  setPage: (page: number) => void
}): React.JSX.Element {
  const t = useTranslate()
  const [result, setResult] = useState<CnbTaskPage | null>()
  const { repoId, kind, state, page } = query
  useEffect(() => {
    let stale = false
    void window.api.hostedReview.listCnbTasks({ repoId, kind, state, page }).then(
      (data) => {
        if (!stale) {
          setResult(data)
        }
      },
      () => {
        if (!stale) {
          setResult(null)
        }
      }
    )
    return () => {
      stale = true
    }
  }, [repoId, kind, state, page])
  if (!result) {
    return (
      <div role="status" className="p-4 text-sm text-muted-foreground">
        {result === null
          ? t(
              'cnbTasks.error',
              'Could not load CNB tasks. Check that the cnb CLI is installed, run cnb status and refresh.'
            )
          : t('cnbTasks.loading', 'Loading CNB tasks…')}
      </div>
    )
  }
  return (
    <>
      <RailPageScroll className="min-h-0 flex-1 overflow-auto scrollbar-sleek">
        {result.items.length === 0 ? (
          <p className="p-4 text-sm text-muted-foreground">
            {t('cnbTasks.empty', 'No matching tasks.')}
          </p>
        ) : null}
        {result.items.map((item) => (
          <a
            key={item.number}
            href={item.url}
            onClick={(event) => openAppHttpLinkFromAnchor(event)}
            className="flex items-center gap-3 border-b border-border/50 px-4 py-3 text-sm hover:bg-muted/50 focus-visible:ring-inset focus-visible:ring-2 focus-visible:ring-ring"
          >
            <span className="w-16 shrink-0 text-muted-foreground tabular-nums">#{item.number}</span>
            <span className="min-w-0 flex-1 truncate" title={item.title}>
              {item.title}
            </span>
            <span className="max-w-36 truncate text-xs text-muted-foreground">{item.author}</span>
            <ExternalLink className="size-3.5 shrink-0 text-muted-foreground" />
          </a>
        ))}
      </RailPageScroll>
      {result.total > CNB_PAGE_SIZE || page > 1 ? (
        <PaginationBar
          currentPage={page - 1}
          totalPages={Math.max(page, Math.ceil(result.total / CNB_PAGE_SIZE))}
          loadingTarget={null}
          onPageChange={setPage}
        />
      ) : null}
    </>
  )
}
