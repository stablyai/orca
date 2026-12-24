import { getLinearSourceScope } from '@/store/slices/linear/linear-slice-scope'
import '@/store/slices/linear/linear-issue-read'
import { confirmLinearIssueWrite } from '@/store/slices/linear/linear-issue-write-publication'
import {
  taskProviderErrorMessage,
  taskProviderErrorText
} from '@/lib/work-items/task-provider-error-copy'
import React, { useEffect, useMemo, useState } from 'react'
import { Check, ChevronDown, FolderKanban, LoaderCircle } from 'lucide-react'
import { toast } from 'sonner'

import { Input } from '@/components/ui/input'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { useStatusAnnouncement } from '@/hooks/use-status-announcement'
import { translate } from '@/i18n/i18n'
import { useTranslate } from '@/i18n/use-translate'
import { getLinearProjectSearchRequestQuery } from '@/components/task-page/linear/projects/linear-project-search-query'
import { linearUpdateIssue } from '@/runtime/linear/runtime-linear-issue-client'
import { linearListProjects } from '@/runtime/linear/runtime-linear-project-client'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import type { LinearIssue } from '../../../../../../shared/linear/issue-types'
import type { LinearProjectSummary } from '../../../../../../shared/linear/project-types'
import type { TaskSourceContext } from '../../../../../../shared/work-items/task-source-context'
import { defaultScopeSource } from '@/runtime/hosts/selection/default-creation-host'
import { appStoreActions } from '@/store/actions'
import { useLatchedOpen } from '@/app-shell/root-surfaces/use-latched-open'

type ProjectPickerProps = {
  issue: LinearIssue
  sourceContext?: TaskSourceContext | null
}

export function LinearIssueProjectSelector({
  issue,
  sourceContext
}: ProjectPickerProps): React.JSX.Element {
  const t = useTranslate()
  return (
    <section className="rounded-xl border border-border/60 bg-card text-card-foreground shadow-xs">
      <div className="flex h-10 items-center gap-1 border-b border-border/50 px-4 text-sm font-medium text-muted-foreground">
        <span>{t('auto.components.LinearIssueWorkspace.b51276c8d6', 'Project')}</span>
        <ChevronDown className="size-3.5" />
      </div>
      <LinearIssueProjectPopover issue={issue} sourceContext={sourceContext}>
        <button
          type="button"
          className="m-3 flex min-h-9 w-[calc(100%-1.5rem)] items-center gap-2 rounded-md px-2 py-1.5 text-left text-sm text-muted-foreground transition hover:bg-accent hover:text-accent-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
        >
          <FolderKanban className="size-4 shrink-0" />
          <span className="min-w-0 flex-1 truncate">
            {issue.project?.name ??
              t('auto.components.LinearIssueWorkspace.519c3587f3', 'Add to project')}
          </span>
          <ChevronDown className="size-3.5 shrink-0" />
        </button>
      </LinearIssueProjectPopover>
    </section>
  )
}

export function LinearIssueProjectPopover({
  issue,
  sourceContext,
  children
}: ProjectPickerProps & { children: React.ReactElement }): React.JSX.Element {
  const [open, setOpen] = useState(false)
  const hasOpened = useLatchedOpen(open)
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>{children}</PopoverTrigger>
      {hasOpened ? (
        <LinearIssueProjectOptions
          issue={issue}
          sourceContext={sourceContext}
          open={open}
          setOpen={setOpen}
        />
      ) : null}
    </Popover>
  )
}

function LinearIssueProjectOptions({
  issue,
  sourceContext,
  open,
  setOpen
}: ProjectPickerProps & { open: boolean; setOpen: (value: boolean) => void }): React.JSX.Element {
  const t = useTranslate()
  const { announce, statusRegion } = useStatusAnnouncement()
  const settings = useAppStoreKey('settings')
  const providerSettings = useMemo(
    () => sourceContext ?? defaultScopeSource(settings),
    [sourceContext, settings]
  )
  const [query, setQuery] = useState('')
  const [savingProjectId, setSavingProjectId] = useState<string | null>()
  const searchLabel = t('auto.components.LinearIssueWorkspace.db3f269d98', 'Search projects')
  const requestQuery = getLinearProjectSearchRequestQuery(query)
  const scope = getLinearSourceScope(providerSettings)
  const { contextKey } = scope
  const [result, setResult] = useState<{
    query: string
    contextKey: string
    workspaceId?: string
    items: LinearProjectSummary[]
  }>()
  const displayedProjects =
    result &&
    result.query === requestQuery &&
    result.contextKey === contextKey &&
    result.workspaceId === issue.workspaceId
      ? result.items
      : undefined

  useEffect(() => {
    if (!open || requestQuery === null) {
      return
    }
    let active = true
    const search = { query: requestQuery, contextKey, workspaceId: issue.workspaceId }
    const timeout = window.setTimeout(() => {
      void linearListProjects(providerSettings, requestQuery, 20, issue.workspaceId)
        .then(({ items }) => {
          if (active) {
            setResult({ ...search, items })
          }
        })
        .catch((error) => {
          if (active) {
            setResult({ ...search, items: [] })
            toast.error(
              error instanceof Error
                ? taskProviderErrorText(error.message)
                : translate(
                    'auto.components.LinearIssueWorkspace.38b80780c2',
                    'Failed to load projects'
                  )
            )
          }
        })
    }, 150)
    return () => {
      active = false
      window.clearTimeout(timeout)
    }
  }, [issue.workspaceId, open, providerSettings, requestQuery, contextKey])

  async function handleSelectProject(project: LinearProjectSummary | null): Promise<void> {
    if (project?.id === issue.project?.id) {
      setOpen(false)
      return
    }
    setSavingProjectId(project?.id ?? null)
    try {
      const result = await linearUpdateIssue(
        providerSettings,
        issue.id,
        { projectId: project?.id ?? null },
        issue.workspaceId
      )
      if (result.ok) {
        const patch = { project: project ?? undefined }
        confirmLinearIssueWrite({
          scope,
          id: issue.id,
          patch,
          publish: () => appStoreActions.patchLinearIssue(issue.id, patch, { scope })
        })
        announce(t('auto.components.LinearIssueWorkspace.f9d4ef9807', 'Project updated'))
        setOpen(false)
      } else {
        toast.error(taskProviderErrorMessage(result))
      }
    } catch (error) {
      toast.error(
        error instanceof Error
          ? taskProviderErrorText(error.message)
          : t('auto.components.LinearIssueWorkspace.8b5b593053', 'Failed to update project')
      )
    } finally {
      setSavingProjectId(undefined)
    }
  }

  return (
    <>
      <PopoverContent className="w-72" align="start" onClick={(event) => event.stopPropagation()}>
        <div className="space-y-2 p-2">
          <Input
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder={searchLabel}
            aria-label={searchLabel}
            className="h-8"
          />
          <div className="max-h-64 overflow-y-auto scrollbar-sleek">
            {issue.project ? (
              <button
                type="button"
                onClick={() => void handleSelectProject(null)}
                disabled={savingProjectId !== undefined}
                className="flex min-h-8 w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-sm text-muted-foreground hover:bg-accent hover:text-accent-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-70"
              >
                <span className="min-w-0 flex-1 truncate">
                  {t('auto.components.TaskPage.linearNoProject', 'No project')}
                </span>
                {savingProjectId === null ? (
                  <LoaderCircle className="size-3.5 animate-spin" />
                ) : null}
              </button>
            ) : null}
            {requestQuery !== null && !displayedProjects ? (
              <div className="flex items-center gap-2 px-2 py-3 text-sm text-muted-foreground">
                <LoaderCircle className="size-3.5 animate-spin" />
                {t('auto.components.LinearIssueWorkspace.937ba6ad9a', 'Loading projects')}
              </div>
            ) : displayedProjects?.length ? (
              displayedProjects.map((project) => (
                <button
                  key={project.id}
                  type="button"
                  onClick={() => void handleSelectProject(project)}
                  disabled={savingProjectId !== undefined}
                  className="flex min-h-8 w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-sm hover:bg-accent focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-70"
                >
                  <span
                    className="size-2 shrink-0 rounded-full bg-muted"
                    style={project.color ? { backgroundColor: project.color } : undefined}
                  />
                  <span className="min-w-0 flex-1 truncate">{project.name}</span>
                  {savingProjectId === project.id ? (
                    <LoaderCircle className="size-3.5 animate-spin" />
                  ) : issue.project?.id === project.id ? (
                    <Check className="size-3.5" />
                  ) : null}
                </button>
              ))
            ) : (
              <div className="px-2 py-3 text-sm text-muted-foreground">
                {query.trim()
                  ? t('auto.components.LinearIssueWorkspace.c11b4e3cc2', 'No projects found.')
                  : t(
                      'auto.components.LinearIssueWorkspace.76ffd3c937',
                      'Search for a project to add.'
                    )}
              </div>
            )}
          </div>
        </div>
      </PopoverContent>
      {statusRegion}
    </>
  )
}
