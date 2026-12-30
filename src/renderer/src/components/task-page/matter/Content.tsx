/** Local patch (item 188): Matter task page content (list, detail, S2 inline editor + new issue dialog). */
import { useState } from 'react'
import type { TaskPageGroups } from '../task-page-groups'
import { LoaderCircle, Pencil, Plus, RefreshCw } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { useIntlLocale, useTranslate } from '@/i18n/use-translate'
import { uiDateTimeFormat } from '@/i18n/ui-intl-formatters'
import { MatterIcon } from '@/components/icons/MatterIcon'
import { cn } from '@/lib/class-names'
import CommentMarkdown from '@/components/comment-markdown/CommentMarkdown'
import { appStoreActions } from '@/store/actions'
import type { MatterIssue, MatterIssueActivityPage } from '#shared/matter/matter-types'
import { MatterIssueEditor, type MatterFieldPatch } from './MatterIssueEditor'
import { MatterCreateIssueDialog } from './MatterCreateIssueDialog'

export type TaskPageMatterContentGroups = Pick<
  TaskPageGroups,
  'providerStatus' | 'sourceState' | 'matterList' | 'composerActions'
>

function MatterDetail({
  issue,
  activity,
  members,
  saving,
  mutationError,
  onClearMutationError,
  onSaveFields,
  onSaveContent,
  onSaveStatus,
  onSaveAssignees,
  onBack,
  onUse
}: {
  issue: MatterIssue
  activity: MatterIssueActivityPage
  members: TaskPageGroups['matterList']['members']
  saving: boolean
  mutationError: string | null
  onClearMutationError: () => void
  onSaveFields: (patch: MatterFieldPatch, baseRev: number) => Promise<MatterIssue | null>
  onSaveContent: (md: string, baseContentRev: number) => Promise<MatterIssue | null>
  onSaveStatus: (status: string, baseRev: number) => Promise<MatterIssue | null>
  onSaveAssignees: (memberIds: string[]) => Promise<MatterIssue | null>
  onBack: () => void
  onUse: (issue: MatterIssue) => void
}): React.JSX.Element {
  const t = useTranslate()
  const intlLocale = useIntlLocale()
  const dateFormat = uiDateTimeFormat({ dateStyle: 'medium', timeStyle: 'short' }, intlLocale)
  const [editing, setEditing] = useState(false)
  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden bg-background">
      <div className="flex min-h-10 flex-none items-center gap-2 border-b border-border/50 bg-muted/35 px-(--rail-page-gutter) py-1">
        <Button type="button" variant="ghost" size="toolbar" onClick={onBack}>
          {t('taskProviders.matter.backToList', 'Back to Matter issues')}
        </Button>
        <div className="ml-auto flex items-center gap-1.5">
          <Button
            type="button"
            variant="ghost"
            size="toolbar"
            onClick={() => {
              onClearMutationError()
              setEditing((current) => !current)
            }}
            aria-pressed={editing}
          >
            <Pencil className="size-3.5" />
            {editing
              ? t('taskProviders.matter.doneEditing', 'Done editing')
              : t('taskProviders.matter.edit', 'Edit')}
          </Button>
          <Button type="button" size="toolbar" onClick={() => onUse(issue)}>
            <Plus className="size-3.5" />
            {t('taskProviders.matter.startWorkspace', 'Start workspace')}
          </Button>
        </div>
      </div>
      {mutationError ? (
        <div
          role="alert"
          className="border-b border-border bg-destructive/10 px-4 py-2 text-xs text-destructive"
        >
          {mutationError}
        </div>
      ) : null}
      <div className="min-h-0 flex-1 overflow-auto scrollbar-sleek">
        <div className="mx-auto max-w-3xl px-6 py-5">
          <div className="flex items-center gap-2 text-xs text-muted-foreground">
            <span className="font-mono">{issue.id}</span>
            <span aria-hidden>·</span>
            <span>{issue.status}</span>
            {issue.priority ? (
              <>
                <span aria-hidden>·</span>
                <span>{issue.priority}</span>
              </>
            ) : null}
          </div>
          {editing ? (
            <MatterIssueEditor
              key={issue.id}
              issue={issue}
              members={members}
              saving={saving}
              onSaveFields={onSaveFields}
              onSaveContent={onSaveContent}
              onSaveStatus={onSaveStatus}
              onSaveAssignees={onSaveAssignees}
              onCancel={() => setEditing(false)}
            />
          ) : (
            <>
              <h1 className="mt-1 text-lg font-semibold text-foreground">{issue.title}</h1>
              <dl className="mt-4 grid grid-cols-[9rem_1fr] gap-x-4 gap-y-1.5 text-sm">
                <dt className="text-muted-foreground">{t('taskProviders.matter.type', 'Type')}</dt>
                <dd>
                  {issue.issueType}
                  {issue.kind ? ` · ${issue.kind}` : ''}
                </dd>
                {issue.assigneeNames?.length || issue.assignees.length > 0 ? (
                  <>
                    <dt className="text-muted-foreground">
                      {t('taskProviders.matter.assignees', 'Assignees')}
                    </dt>
                    <dd>
                      {(issue.assigneeNames?.length ? issue.assigneeNames : issue.assignees).join(
                        ', '
                      )}
                    </dd>
                  </>
                ) : null}
                {issue.areas.length + issue.labels.length > 0 ? (
                  <>
                    <dt className="text-muted-foreground">
                      {t('taskProviders.matter.labels', 'Labels')}
                    </dt>
                    <dd>{[...issue.areas, ...issue.labels].join(', ')}</dd>
                  </>
                ) : null}
                {issue.startDate || issue.dueDate ? (
                  <>
                    <dt className="text-muted-foreground">
                      {t('taskProviders.matter.dates', 'Dates')}
                    </dt>
                    <dd>{[issue.startDate, issue.dueDate].filter(Boolean).join(' → ')}</dd>
                  </>
                ) : null}
                {issue.projectId ? (
                  <>
                    <dt className="text-muted-foreground">
                      {t('taskProviders.matter.project', 'Project')}
                    </dt>
                    <dd className="font-mono text-xs">{issue.projectId}</dd>
                  </>
                ) : null}
              </dl>
              {issue.md?.trim() ? (
                <div className="mt-6 border-t border-border/50 pt-4 text-sm">
                  <CommentMarkdown content={issue.md} />
                </div>
              ) : null}
            </>
          )}
          <div className="mt-6 border-t border-border/50 pt-4">
            <h2 className="text-sm font-semibold text-foreground">
              {t('taskProviders.matter.activity', 'Activity')}
            </h2>
            {activity.items.length === 0 ? (
              <p className="mt-2 text-xs text-muted-foreground">
                {t('taskProviders.matter.noActivity', 'No activity yet.')}
              </p>
            ) : (
              <ul className="mt-2 divide-y divide-border/50">
                {activity.items.map((item) => (
                  <li key={item.id} className="py-2 text-xs">
                    <div className="flex items-center gap-2 text-muted-foreground">
                      <span className="font-medium text-foreground">
                        {item.actorName ?? item.actorId}
                      </span>
                      <span>{item.eventType}</span>
                      <span className="ml-auto tabular-nums">{dateFormat.format(item.at)}</span>
                    </div>
                    {item.body ? <p className="mt-1 text-foreground">{item.body}</p> : null}
                  </li>
                ))}
              </ul>
            )}
          </div>
        </div>
      </div>
    </div>
  )
}

function MatterIssueList({
  issues,
  loading,
  error,
  hasMore,
  onRefresh,
  onLoadMore,
  onOpen,
  onNewIssue
}: {
  issues: MatterIssue[]
  loading: boolean
  error: string | null
  hasMore: boolean
  onRefresh: () => void
  onLoadMore: () => void
  onOpen: (issueId: string) => void
  onNewIssue: () => void
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden bg-background">
      <div className="flex min-h-10 flex-none items-center justify-between gap-3 border-b border-border/50 bg-muted/35 px-(--rail-page-gutter) py-1">
        <div className="flex items-center gap-2 text-[11px] font-medium uppercase tracking-[0.12em] text-muted-foreground">
          <MatterIcon className="size-3.5" />
          {t('taskProviders.matter.listLabel', 'Matter issues')}
        </div>
        <div className="flex items-center gap-2 text-2xs text-muted-foreground">
          <span>
            {t('taskProviders.matter.shownCount', '{{count}} shown', { count: issues.length })}
          </span>
          <Button type="button" size="toolbar" onClick={onNewIssue}>
            <Plus className="size-3.5" />
            {t('taskProviders.matter.newIssue', 'New issue')}
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            aria-label={t('taskProviders.matter.refresh', 'Refresh Matter issues')}
            onClick={onRefresh}
            disabled={loading}
          >
            <RefreshCw className={cn('size-3.5', loading && 'animate-spin')} />
          </Button>
        </div>
      </div>
      {error ? (
        <div className="border-b border-border px-4 py-3 text-sm text-destructive">{error}</div>
      ) : null}
      <div className="min-h-0 flex-1 overflow-auto scrollbar-sleek">
        {loading && issues.length === 0 ? (
          <div className="flex items-center justify-center py-14">
            <LoaderCircle className="size-5 animate-spin text-muted-foreground" />
          </div>
        ) : issues.length === 0 ? (
          <p className="px-4 py-10 text-center text-sm text-muted-foreground">
            {t('taskProviders.matter.empty', 'No Matter issues match this filter.')}
          </p>
        ) : (
          <ul className="divide-y divide-border/50">
            {issues.map((issue) => (
              <li key={issue.id}>
                <button
                  type="button"
                  onClick={() => onOpen(issue.id)}
                  className="flex w-full items-center gap-3 px-(--rail-page-gutter) py-2.5 text-left transition-colors hover:bg-accent/60"
                >
                  <span
                    aria-hidden
                    className={cn(
                      'size-2.5 shrink-0 rounded-full',
                      issue.state === 'closed' ? 'bg-status-success' : 'bg-muted-foreground/50'
                    )}
                  />
                  <span className="w-24 shrink-0 truncate font-mono text-xs text-muted-foreground">
                    {issue.id}
                  </span>
                  <span className="min-w-0 flex-1 truncate text-sm text-foreground">
                    {issue.title}
                  </span>
                  <span className="hidden shrink-0 text-xs text-muted-foreground sm:inline">
                    {issue.status}
                  </span>
                </button>
              </li>
            ))}
          </ul>
        )}
        {hasMore ? (
          <div className="flex justify-center py-3">
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={onLoadMore}
              disabled={loading}
            >
              {loading
                ? t('taskProviders.matter.loadingMore', 'Loading…')
                : t('taskProviders.matter.loadMore', 'Load more')}
            </Button>
          </div>
        ) : null}
      </div>
    </div>
  )
}

export function TaskPageMatterContent({
  groups
}: {
  groups: TaskPageMatterContentGroups
}): React.JSX.Element | null {
  const t = useTranslate()
  const { matterStatusReady, matterConnected } = groups.providerStatus
  const { taskSource } = groups.sourceState
  const { handleUseMatterItem } = groups.composerActions
  const {
    issues,
    loading,
    error,
    hasMore,
    loadMore,
    refresh,
    selectedIssueId,
    setSelectedIssueId,
    detail,
    detailLoading,
    detailError,
    members,
    saving,
    mutationError,
    clearMutationError,
    newIssueOpen,
    setNewIssueOpen,
    projects,
    projectId,
    saveFields,
    saveContent,
    saveStatus,
    saveAssignees,
    createIssue
  } = groups.matterList
  if (taskSource !== 'matter') {
    return null
  }
  if (!matterStatusReady) {
    return (
      <div className="mt-4 flex items-center justify-center py-14">
        <LoaderCircle className="size-5 animate-spin text-muted-foreground" />
      </div>
    )
  }
  if (!matterConnected) {
    return (
      <div className="mt-4 flex flex-col items-center justify-center rounded-md border border-border/50 bg-muted/50 px-6 py-14 text-center shadow-sm">
        <MatterIcon className="mb-4 size-8 text-muted-foreground/60" />
        <p className="text-base font-medium text-foreground">
          {t('taskProviders.matter.connectEmptyTitle', 'Connect Matter')}
        </p>
        <p className="mt-2 max-w-sm text-sm text-muted-foreground">
          {t(
            'taskProviders.matter.connectEmptyDescription',
            'Add your Matter server URL and personal access token in Settings > Tasks to browse issues here.'
          )}
        </p>
        <Button
          className="mt-5"
          onClick={() => {
            appStoreActions.openSettingsPage()
            appStoreActions.openSettingsTarget({ pane: 'tasks', repoId: null })
          }}
        >
          {t('taskProviders.matter.openSettings', 'Open Settings')}
        </Button>
      </div>
    )
  }
  if (selectedIssueId) {
    if (detailLoading) {
      return (
        <div className="mt-4 flex items-center justify-center py-14">
          <LoaderCircle className="size-5 animate-spin text-muted-foreground" />
        </div>
      )
    }
    if (detailError) {
      return (
        <div className="flex flex-col">
          <div className="flex min-h-10 items-center border-b border-border/50 bg-muted/35 px-(--rail-page-gutter) py-1">
            <Button
              type="button"
              variant="ghost"
              size="toolbar"
              onClick={() => setSelectedIssueId(null)}
            >
              {t('taskProviders.matter.backToList', 'Back to Matter issues')}
            </Button>
          </div>
          <div className="border-b border-border px-4 py-4 text-sm text-destructive">
            {detailError}
          </div>
        </div>
      )
    }
    return detail ? (
      <MatterDetail
        issue={detail.issue}
        activity={detail.activity}
        members={members}
        saving={saving}
        mutationError={mutationError}
        onClearMutationError={clearMutationError}
        onSaveFields={(patch, baseRev) => saveFields(detail.issue, baseRev, patch)}
        onSaveContent={(md, baseContentRev) => saveContent(detail.issue, baseContentRev, md)}
        onSaveStatus={(status, baseRev) => saveStatus(detail.issue, baseRev, status)}
        onSaveAssignees={(memberIds) => saveAssignees(detail.issue, memberIds)}
        onBack={() => setSelectedIssueId(null)}
        onUse={handleUseMatterItem}
      />
    ) : null
  }
  return (
    <>
      <MatterIssueList
        issues={issues}
        loading={loading}
        error={error}
        hasMore={hasMore}
        onRefresh={refresh}
        onLoadMore={loadMore}
        onOpen={setSelectedIssueId}
        onNewIssue={() => {
          clearMutationError()
          setNewIssueOpen(true)
        }}
      />
      <MatterCreateIssueDialog
        open={newIssueOpen}
        onOpenChange={(open) => {
          if (!open) {
            clearMutationError()
          }
          setNewIssueOpen(open)
        }}
        projects={projects}
        defaultProjectId={projectId}
        saving={saving}
        error={mutationError}
        onCreate={createIssue}
      />
    </>
  )
}
