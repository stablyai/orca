import { useEffect, useRef, useState } from 'react'
import {
  ArrowLeft,
  ArrowRight,
  ChevronDown,
  CircleDot,
  CircleDashed,
  Copy,
  ExternalLink,
  FileText,
  GitCommitHorizontal,
  GitMerge,
  GitPullRequest,
  History,
  ListChecks,
  MessageSquare,
  RefreshCw,
  Users
} from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { ButtonGroup } from '@/components/ui/button-group'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { DialogError } from '@/components/ui/dialog-parts'
import { LoadingSpinner } from '@/components/ui/LoadingSpinner'
import { openAppHttpLink } from '@/lib/browser/navigation/app-http-link-open'
import { CnbConversation } from './CnbConversation'
import { cn } from '@/lib/class-names'
import { getSolidStateTone } from '@/components/pull-request-page/presentation/state-badge'
import { WorkItemBreadcrumb, WorkItemTitle } from '../WorkItemDetailHeading'
import type {
  CnbAction,
  CnbDetailTarget,
  CnbSection
} from '../../../../../shared/work-items/cnb-native-tasks'
import { CnbTaskAction, actionScope } from './CnbTaskAction'
import { useCnbRead, openCnbWorkspace } from './cnb-task-client'
import { useCnbLabels } from './cnb-task-labels'
import { CnbWorkspaceLink } from './CnbWorkspaceLink'
import { CnbDetailEntries, type CnbEntry } from './CnbDetailEntries'
import { CnbCommitSha } from './CnbCommitChecks'
import { CnbConnectorLink, isCnbAccessError } from '@/components/integrations/cnb/CnbConnectorLink'

const prTabs = [
  ['detail', MessageSquare],
  ['checks', ListChecks],
  ['files', FileText],
  ['commits', GitCommitHorizontal],
  ['reviews', Users],
  ['builds', History]
] as const
export function CnbTaskDetail({
  repo,
  kind,
  item,
  initialSection,
  onClose
}: CnbDetailTarget & { onClose: () => void }) {
  const label = useCnbLabels(),
    pr = kind === 'pulls'
  const [section, setSection] = useState<CnbSection>(initialSection),
    [page, setPage] = useState(1),
    [revision, setRevision] = useState(0),
    [reviewId, setReviewId] = useState<string>(),
    [editor, setEditor] = useState<{ action: CnbAction; entry?: CnbEntry }>()
  const refresh = () => setRevision((n) => n + 1)
  const details = useCnbRead(
    { mode: 'read', repo, kind, number: item.number, section: 'detail', page: 1 },
    revision
  )
  const permissions = useCnbRead({ mode: 'scopes', repo }, revision)
  const row = details.data?.rows?.[0],
    display = row ?? item,
    state = display.state,
    open = state === 'open'
  const activeSection =
    section === 'detail'
      ? 'comments'
      : section === 'reviews' && reviewId
        ? 'reviewComments'
        : section
  const sub = useCnbRead(
    { mode: 'read', repo, kind, number: item.number, section: activeSection, page, reviewId },
    revision
  )
  const url = `https://cnb.cool/${repo.split('/').map(encodeURIComponent).join('/')}/-/${kind}/${item.number}`
  const disabled = (action: CnbAction) =>
    !row ||
    (!!permissions.data?.scopes && !permissions.data.scopes.includes(actionScope(action, kind)))
  const showAction = (action: CnbAction, entry?: CnbEntry) => setEditor({ action, entry })
  const extraActions: CnbAction[] = [
    'labels',
    ...(pr
      ? open
        ? (['addAssignees', 'removeAssignees', 'reviewers', 'removeReviewers'] as const)
        : []
      : (['assignees'] as const)),
    ...(open ? (['close'] as const) : []),
    ...(state === 'closed' ? (['reopen'] as const) : [])
  ]
  const headingRef = useRef<HTMLElement>(null)
  useEffect(() => {
    headingRef.current?.focus({ preventScroll: true })
  }, [])
  const StateIcon =
    state === 'merged'
      ? GitMerge
      : pr
        ? GitPullRequest
        : state === 'closed'
          ? CircleDashed
          : CircleDot
  const fields = (['assignees', 'reviewers', 'labels', 'sha'] as const).filter(
    (field) => display[field] && (pr || field === 'assignees' || field === 'labels')
  )
  const metadata = fields.length > 0 && (
    <dl
      className={cn('grid gap-3', !pr && 'flex flex-wrap gap-x-6 border-b border-border/60 pb-4')}
    >
      {fields.map((field) => (
        <div key={field} className="flex min-w-0 flex-wrap items-baseline gap-x-2">
          <dt className="text-xs font-medium text-muted-foreground">{label(field)}</dt>
          <dd className="min-w-0 break-words text-sm">
            {field === 'sha' ? <CnbCommitSha sha={display.sha!} /> : display[field]}
          </dd>
        </div>
      ))}
    </dl>
  )
  const scopes = permissions.data?.scopes
  const missingAccess =
    scopes &&
    (!scopes.includes(actionScope('comment', kind)) || !scopes.includes(actionScope('edit', kind)))
  const denied = isCnbAccessError(sub.error)
  const entries = sub.error ? (
    <div className="grid justify-items-start gap-2 py-4">
      <DialogError onRetry={denied ? undefined : refresh}>{sub.error}</DialogError>
      {denied && <CnbConnectorLink />}
    </div>
  ) : sub.data ? (
    <CnbDetailEntries
      section={activeSection}
      data={sub.data}
      page={page}
      onPage={setPage}
      onReview={(id) => {
        setPage(1)
        setReviewId(id)
      }}
      onAction={showAction}
      canComment={!disabled('comment')}
      open={open}
    />
  ) : (
    <p role="status" className="flex items-center gap-2 text-sm text-muted-foreground">
      <LoadingSpinner />
      {label('loading')}
    </p>
  )
  const conversation = (
    <CnbConversation
      pr={pr}
      metadata={metadata}
      display={display}
      row={row}
      error={details.error}
      refresh={refresh}
      disabled={disabled}
      showAction={showAction}
      entries={entries}
    />
  )
  const repoParts = repo.split('/')
  return (
    <section
      ref={headingRef}
      tabIndex={-1}
      aria-label={display.title}
      className={cn(
        '@container/detail flex h-full min-h-0 min-w-0 flex-col overflow-y-auto scrollbar-sleek bg-background outline-none',
        !pr && 'rounded-md border border-border/50 shadow-sm'
      )}
    >
      {!denied &&
        (isCnbAccessError(details.error) ||
          isCnbAccessError(permissions.error) ||
          missingAccess) && (
          <div className="rail-page-row-gutter py-2">
            <CnbConnectorLink />
          </div>
        )}
      <WorkItemBreadcrumb
        backLabel={label(pr ? 'pullsList' : 'issuesList')}
        onBack={onClose}
        repository={{ owner: repoParts.slice(0, -1).join('/'), repo: repoParts.at(-1) ?? repo }}
        number={item.number}
      >
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label={label('copyLink')}
          onClick={() =>
            void window.api.ui.writeClipboardText(url).then(
              () => toast.success(label('copied')),
              () => toast.error(label('copyFailed'))
            )
          }
        >
          <Copy />
        </Button>
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label={label('external')}
          onClick={() => openAppHttpLink(url)}
        >
          <ExternalLink />
        </Button>
      </WorkItemBreadcrumb>
      <header className="border-b border-border/60 px-6 py-5">
        <div className="flex flex-wrap items-start gap-4">
          <div className="min-w-0 basis-full @2xl/detail:flex-1">
            <WorkItemTitle title={display.title} number={item.number} pr={pr} />
            <div className="mt-3 flex flex-wrap items-center gap-2 text-sm text-muted-foreground">
              <span
                className={cn(
                  'inline-flex items-center gap-1.5 rounded-full px-3 py-1 text-xs font-medium',
                  getSolidStateTone({
                    type: pr ? 'pr' : 'issue',
                    state:
                      state === 'merged' || state === 'closed' || state === 'draft' ? state : 'open'
                  })
                )}
              >
                <StateIcon className="size-3.5" />
                {label(state)}
              </span>
              <strong className="font-medium text-foreground">{display.author}</strong>
              {pr && (display.head || display.base) && (
                <>
                  <code className="break-all rounded-md bg-muted px-1.5 text-xs">
                    {display.base}
                  </code>
                  <ArrowLeft className="size-3.5" />
                  <code className="break-all rounded-md bg-muted px-1.5 text-xs">
                    {display.head}
                  </code>
                </>
              )}
            </div>
          </div>
          <DropdownMenu modal={false}>
            <ButtonGroup>
              <Button
                size="sm"
                onClick={() => {
                  onClose()
                  openCnbWorkspace(repo, kind, item.number)
                }}
              >
                {label('workspace')}
                <ArrowRight />
              </Button>
              <DropdownMenuTrigger asChild>
                <Button size="icon-sm" aria-label={label('actions')}>
                  <ChevronDown />
                </Button>
              </DropdownMenuTrigger>
            </ButtonGroup>
            <DropdownMenuContent align="end">
              <CnbWorkspaceLink url={url} title={display.title} />
              <DropdownMenuItem onSelect={refresh}>
                <RefreshCw />
                {label('refresh')}
              </DropdownMenuItem>
              <DropdownMenuSeparator />
              {extraActions.map((a) => (
                <DropdownMenuItem key={a} disabled={disabled(a)} onSelect={() => showAction(a)}>
                  {label(a)}
                </DropdownMenuItem>
              ))}
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      </header>
      {pr ? (
        <Tabs
          value={section}
          onValueChange={(s) => {
            const tab = prTabs.find(([value]) => value === s)
            if (!tab) {
              return
            }
            setSection(tab[0])
            setPage(1)
            setReviewId(undefined)
          }}
        >
          <div className="min-w-0 overflow-x-auto scrollbar-sleek border-b border-border/60 px-4">
            <TabsList variant="line" aria-label={label('sections')} className="mb-px justify-start">
              {prTabs.map(([key, Icon]) => (
                <TabsTrigger key={key} value={key}>
                  <Icon className="size-3.5" />
                  {label(key === 'detail' ? 'conversation' : key)}
                </TabsTrigger>
              ))}
            </TabsList>
          </div>
          <TabsContent value={section} className="min-w-0 mx-4 mb-4">
            {section === 'detail' ? (
              conversation
            ) : (
              <>
                {section === 'reviews' && (
                  <div className="mb-3 flex gap-2">
                    {reviewId && (
                      <Button
                        variant="ghost"
                        size="xs"
                        onClick={() => {
                          setPage(1)
                          setReviewId(undefined)
                        }}
                      >
                        {label('back')}
                      </Button>
                    )}
                    {open && (
                      <Button
                        size="xs"
                        variant="outline"
                        disabled={disabled('review')}
                        onClick={() => showAction('review')}
                      >
                        {label('review')}
                      </Button>
                    )}
                  </div>
                )}
                {entries}
              </>
            )}
          </TabsContent>
        </Tabs>
      ) : (
        <div className="min-w-0 p-6">{conversation}</div>
      )}
      {editor && row && (
        <CnbTaskAction
          repo={repo}
          kind={kind}
          row={row}
          {...editor}
          onClose={() => setEditor(undefined)}
          onSaved={(m) => {
            setEditor(undefined)
            toast.success(m)
            refresh()
          }}
        />
      )}
    </section>
  )
}
