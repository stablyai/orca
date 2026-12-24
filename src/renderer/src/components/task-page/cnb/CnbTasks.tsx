import { createNonSecureContextUuid } from '../../../../../shared/identifiers/non-secure-context-uuid'
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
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
            <Select value={repoId} onValueChange={setId}>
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
            onValueChange={setKind}
          />
        }
        end={
          <Button
            size="sm"
            variant="outline"
            aria-pressed={state === 'closed'}
            onClick={() => {
              setState(state === 'open' ? 'closed' : 'open')
            }}
          >
            {state === 'open' ? t('cnbTasks.open', 'Open') : t('cnbTasks.closed', 'Closed')}
          </Button>
        }
      />
      <RailPageBody>
        <CnbList
          key={JSON.stringify([repoId, project.path, kind, state])}
          query={{ repoId, project: project.path, kind, state }}
          revision={revision}
        />
      </RailPageBody>
    </>
  )
}

function CnbList({
  query,
  revision
}: {
  query: Omit<CnbTaskQuery, 'page'>
  revision: number
}): React.JSX.Element {
  const [page, setPage] = useState(0)
  const [total, setTotal] = useState(0)
  const pager = useRef<HTMLDivElement>(null)
  const restoreFocus = useRef(false)
  useLayoutEffect(() => {
    if (restoreFocus.current) {
      restoreFocus.current = false
      pager.current
        ?.querySelector<HTMLButtonElement>('[aria-current="page"]')
        ?.focus({ preventScroll: true })
    }
  }, [page])
  return (
    <>
      <CnbRows
        key={`${page}:${revision}`}
        query={{ ...query, page: page + 1 }}
        onTotal={setTotal}
      />
      {total > CNB_PAGE_SIZE || page > 0 ? (
        <div ref={pager}>
          <PaginationBar
            currentPage={page}
            totalPages={Math.max(page + 1, Math.ceil(total / CNB_PAGE_SIZE))}
            loadingTarget={null}
            onPageChange={(next) => {
              restoreFocus.current = next !== page && !!pager.current?.matches(':focus-within')
              setPage(next)
            }}
          />
        </div>
      ) : null}
    </>
  )
}

function CnbRows({
  query,
  onTotal
}: {
  query: CnbTaskQuery
  onTotal: (total: number) => void
}): React.JSX.Element {
  const t = useTranslate()
  const [result, setResult] = useState<CnbTaskPage | 'busy' | null>()
  const { repoId, project, kind, state, page } = query
  useEffect(() => {
    const requestId = createNonSecureContextUuid()
    let pending = true
    void window.api.hostedReview
      .listCnbTasks({ repoId, project, kind, state, page }, requestId)
      .then(
        (data) => {
          if (pending) {
            pending = false
            if (data === null) {
              setResult('busy')
              return
            }
            if (data.project !== project) {
              setResult(null)
              return
            }
            onTotal(data.total)
            setResult(data)
          }
        },
        () => {
          if (pending) {
            pending = false
            setResult(null)
          }
        }
      )
    return () => {
      if (pending) {
        pending = false
        void window.api.hostedReview.cancelCnbTasks(requestId).catch(() => undefined)
      }
    }
  }, [repoId, project, kind, state, page, onTotal])
  if (result === 'busy') {
    return (
      <div role="status" className="flex-1 p-4 text-sm text-muted-foreground">
        {t('cnbTasks.busy', 'CNB is busy. Refresh in a moment.')}
      </div>
    )
  }
  if (!result) {
    return (
      <div role="status" className="flex-1 p-4 text-sm text-muted-foreground">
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
  )
}
