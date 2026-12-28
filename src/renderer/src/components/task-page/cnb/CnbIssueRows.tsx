import { useEffect, useRef, useState } from 'react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import type { CnbKind, CnbTaskRow } from '#shared/work-items/cnb-native-tasks'
import { cn } from '@/lib/class-names'
import {
  GITHUB_TASK_STICKY_ID_CELL_CLASS,
  GITHUB_TASK_STICKY_TITLE_CELL_CLASS
} from '../task-page-source-context'
import { CnbConnectorLink, isCnbAccessError } from '@/components/integrations/cnb/CnbConnectorLink'
import { useCnbRead, openCnbWorkspace } from '@/lib/work-items/cnb/cnb-task-client'
import { appStoreActions } from '@/store/actions'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { CnbTaskAction, actionScope } from './CnbTaskAction'
import { useCnbLabels } from '@/lib/work-items/cnb/cnb-task-labels'
export function CnbIssueRows({
  kind,
  grid,
  management
}: {
  kind: CnbKind
  grid: string
  management: boolean
}) {
  const label = useCnbLabels(),
    [revision, refresh] = useState(0),
    [configRev, configure] = useState(0),
    [page, setPage] = useState(1),
    [state, setState] = useState<'open' | 'closed' | 'all'>('open'),
    [draft, setDraft] = useState(''),
    [search, setSearch] = useState(''),
    [creating, setCreating] = useState(false),
    [notice, setNotice] = useState('')
  const config = useCnbRead({ mode: 'config' }, configRev),
    repo = config.data?.repo ?? '',
    native = !!config.data?.nativeVersion
  const detailOpen = useAppStoreKey('taskPageData', (data) => !!data.openCnbDetail)
  const [returnToRow, setReturnToRow] = useState<string | null>(null)
  const rowButton = useRef<HTMLButtonElement | null>(null)
  const list = useCnbRead(
    repo && !detailOpen ? { mode: 'read', repo, kind, section: 'list', page, state, search } : null,
    revision
  )
  const permissions = useCnbRead(repo && native ? { mode: 'scopes', repo } : null, configRev),
    scopes = permissions.data?.scopes
  useEffect(() => {
    if (!detailOpen && list.data && returnToRow) {
      rowButton.current?.focus({ preventScroll: true })
      setReturnToRow(null)
    }
  }, [detailOpen, list.data, returnToRow])
  function openDetail(item: CnbTaskRow, initialSection: 'detail' | 'checks') {
    setReturnToRow(item.number)
    appStoreActions.openTaskPage(
      { taskSource: 'github', openCnbDetail: { repo, kind, item, initialSection } },
      { recordTasksInteraction: false }
    )
  }
  return (
    <>
      <div className="grid gap-1 border-b rail-page-row-gutter py-2">
        <div className="flex flex-wrap items-center gap-2 text-xs">
          <strong>
            {label('provider')} · {repo || label('repository')}
          </strong>
          <Button
            variant="ghost"
            size="xs"
            onClick={() => {
              refresh((n) => n + 1)
              configure((n) => n + 1)
            }}
          >
            {label('refresh')}
          </Button>
          {native && (
            <Button
              size="xs"
              variant="outline"
              disabled={!repo || (!!scopes && !scopes.includes(actionScope('create', kind)))}
              onClick={() => setCreating(true)}
            >
              {label('create')} {label(kind === 'issues' ? 'issue' : 'pr')}
            </Button>
          )}
        </div>
        {repo && (
          <form
            className="flex flex-wrap items-center gap-1"
            onSubmit={(e) => {
              e.preventDefault()
              setSearch(draft)
              setPage(1)
            }}
          >
            {(['open', 'closed', 'all'] as const).map((id) => (
              <Button
                key={id}
                size="xs"
                type="button"
                variant={id === state ? 'secondary' : 'ghost'}
                aria-pressed={id === state}
                onClick={() => {
                  setPage(1)
                  setState(id)
                }}
              >
                {label(id)}
              </Button>
            ))}
            {native && (
              <>
                <Input
                  className="h-7 w-48"
                  aria-label={label(kind === 'issues' ? 'keyword' : 'baseFilter')}
                  placeholder={label(kind === 'issues' ? 'keyword' : 'baseFilter')}
                  value={draft}
                  onChange={(e) => setDraft(e.target.value)}
                />
                <Button variant="outline" size="xs">
                  {label('filter')}
                </Button>
              </>
            )}
          </form>
        )}
        {config.data && !native && (
          <p className="text-xs text-muted-foreground">{label('legacy')}</p>
        )}
      </div>
      {(list.error || config.error) && (
        <p role="alert" className="rail-page-row-gutter py-2 text-sm text-destructive">
          {list.error || config.error}
        </p>
      )}
      {((config.data &&
        (!repo ||
          config.data.hasToken === false ||
          (scopes && !scopes.includes(actionScope('create', kind))))) ||
        isCnbAccessError(list.error) ||
        isCnbAccessError(permissions.error)) && (
        <div className="flex flex-wrap items-center gap-2 rail-page-row-gutter py-2 text-sm text-muted-foreground">
          {!list.error && (
            <span>
              {!repo
                ? label('noRepo')
                : config.data?.hasToken === false
                  ? label('publicAccess')
                  : label('permissionRequired')}
            </span>
          )}
          <CnbConnectorLink />
        </div>
      )}
      {!list.error && !config.error && !(config.data && !repo) && !list.data?.rows?.length && (
        <p role="status" className="rail-page-row-gutter py-2 text-sm text-muted-foreground">
          {list.data ? label('empty') : label('loading')}
        </p>
      )}
      {list.data?.rows?.map((row) => (
        <div
          key={row.number}
          data-task-source="cnb"
          className={cn(
            'grid min-h-12 items-center gap-3 border-b border-border/40 rail-page-row-gutter py-2 text-xs',
            grid
          )}
        >
          <span className={GITHUB_TASK_STICKY_ID_CELL_CLASS}>#{row.number}</span>
          <div className={GITHUB_TASK_STICKY_TITLE_CELL_CLASS}>
            <button
              ref={returnToRow === row.number ? rowButton : undefined}
              className="block max-w-full truncate text-left text-sm font-medium hover:underline"
              onClick={() => {
                openDetail(row, 'detail')
              }}
            >
              {row.title}
            </button>
            {row.head && (
              <span className="text-muted-foreground">
                {row.head} → {row.base}
              </span>
            )}
          </div>
          {kind === 'issues' && <span>{row.assignees || '—'}</span>}
          {management ? (
            <>
              <span>{row.reviewers || '—'}</span>
              <Button
                variant="ghost"
                size="xs"
                onClick={() => {
                  openDetail(row, 'checks')
                }}
              >
                {label('checks')}
              </Button>
              <span>{row.merge || label(row.state)}</span>
            </>
          ) : (
            <span>{label(row.state)}</span>
          )}
          <span>{row.updated?.slice(0, 10) || '—'}</span>
          <Button
            size="xs"
            variant="outline"
            onClick={() => openCnbWorkspace(repo, kind, row.number)}
          >
            {label('workspace')}
          </Button>
        </div>
      ))}
      {(page > 1 || list.data?.more) && (
        <div className="flex items-center gap-2 rail-page-row-gutter">
          <Button variant="ghost" size="xs" disabled={page === 1} onClick={() => setPage(page - 1)}>
            {label('previous')}
          </Button>
          {page}
          <Button
            variant="ghost"
            size="xs"
            disabled={!list.data?.more}
            onClick={() => setPage(page + 1)}
          >
            {label('next')}
          </Button>
        </div>
      )}
      {notice && <p role="status">{notice}</p>}
      {creating && (
        <CnbTaskAction
          action="create"
          repo={repo}
          kind={kind}
          onClose={() => setCreating(false)}
          onSaved={(msg) => {
            setCreating(false)
            setNotice(msg)
            refresh((n) => n + 1)
          }}
        />
      )}
    </>
  )
}
