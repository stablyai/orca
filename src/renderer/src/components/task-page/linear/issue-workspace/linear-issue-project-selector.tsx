import { getLinearSourceScope } from '@/store/slices/linear/linear-slice-scope'
import { confirmLinearIssueWrite } from '@/store/slices/linear/linear-issue-write-publication'
import {
  taskProviderErrorMessage,
  taskProviderErrorText
} from '@/lib/work-items/task-provider-error-copy'
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Check, ChevronDown, FolderKanban, LoaderCircle } from 'lucide-react'
import { toast } from 'sonner'

import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { useStatusAnnouncement } from '@/hooks/use-status-announcement'
import { useMountedRef } from '@/hooks/useMountedRef'
import { translate } from '@/i18n/i18n'
import { useTranslate } from '@/i18n/use-translate'
import { getLinearProjectSearchRequestQuery } from '@/components/task-page/linear/projects/linear-project-search-query'
import { linearUpdateIssue } from '@/runtime/linear/runtime-linear-issue-client'
import { linearListProjects } from '@/runtime/linear/runtime-linear-project-client'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import type { LinearIssue } from '#shared/linear/issue-types'
import type { LinearProjectSummary } from '#shared/linear/project-types'
import type { TaskSourceContext } from '#shared/work-items/task-source-context'
import { defaultScopeSource } from '@/runtime/hosts/selection/default-creation-host'
import { appStoreActions } from '@/store/actions'

type SettledProjectSearch = {
  query: string
  workspaceId: string | undefined
  providerSettings: TaskSourceContext | ReturnType<typeof defaultScopeSource>
  failed: boolean
}

export function LinearIssueProjectSelector({
  issue,
  sourceContext
}: {
  issue: LinearIssue
  sourceContext?: TaskSourceContext | null
}): React.JSX.Element {
  const t = useTranslate()
  const { announce, statusRegion } = useStatusAnnouncement()
  const settings = useAppStoreKey('settings')
  const providerSettings = useMemo(
    () => sourceContext ?? defaultScopeSource(settings),
    [settings, sourceContext]
  )
  const patchLinearIssue = appStoreActions.patchLinearIssue
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState('')
  const [projects, setProjects] = useState<LinearProjectSummary[]>([])
  const [settledRequest, setSettledRequest] = useState<SettledProjectSearch | null>(null)
  const [savingProjectId, setSavingProjectId] = useState<string | null>(null)
  const searchRequestIdRef = useRef(0)
  const mountedRef = useMountedRef()
  const requestQuery = getLinearProjectSearchRequestQuery(query)
  const requestSettled =
    settledRequest !== null &&
    settledRequest.query === requestQuery &&
    settledRequest.workspaceId === issue.workspaceId &&
    settledRequest.providerSettings === providerSettings
  const displayedProjects = requestQuery === null ? [] : projects
  // Treat pending debounced queries as loading so the empty state never flashes before the search runs.
  const displayedLoading = open && requestQuery !== null && !requestSettled
  const searchFailed =
    requestSettled && settledRequest.failed && displayedProjects.length === 0 && query.trim() !== ''

  const handleOpenChange = useCallback((nextOpen: boolean): void => {
    setOpen(nextOpen)
    if (!nextOpen) {
      setQuery('')
      setSettledRequest(null)
    }
  }, [])

  useEffect(() => {
    const requestId = ++searchRequestIdRef.current
    if (!open || requestQuery === null) {
      return () => {
        searchRequestIdRef.current += 1
      }
    }
    const settle = (items: LinearProjectSummary[], failed: boolean): void => {
      setProjects(items)
      setSettledRequest({
        query: requestQuery,
        workspaceId: issue.workspaceId,
        providerSettings,
        failed
      })
    }
    const timeout = window.setTimeout(() => {
      void linearListProjects(providerSettings, requestQuery, 20, issue.workspaceId)
        .then((result) => {
          if (mountedRef.current && requestId === searchRequestIdRef.current) {
            settle(result.items, false)
          }
        })
        .catch((error) => {
          if (mountedRef.current && requestId === searchRequestIdRef.current) {
            settle([], true)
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
      searchRequestIdRef.current += 1
      window.clearTimeout(timeout)
    }
  }, [issue.workspaceId, mountedRef, open, providerSettings, requestQuery])

  const handleSelectProject = useCallback(
    async (project: LinearProjectSummary) => {
      const scope = getLinearSourceScope(providerSettings)
      setSavingProjectId(project.id)
      try {
        const result = await linearUpdateIssue(
          providerSettings,
          issue.id,
          { projectId: project.id },
          issue.workspaceId
        )
        if (result.ok) {
          confirmLinearIssueWrite({
            scope,
            id: issue.id,
            patch: { project },
            publish: () => patchLinearIssue(issue.id, { project }, { scope })
          })
          announce(translate('auto.components.LinearIssueWorkspace.f9d4ef9807', 'Project updated'))
          handleOpenChange(false)
        } else {
          toast.error(taskProviderErrorMessage(result))
        }
      } catch (error) {
        toast.error(
          error instanceof Error
            ? taskProviderErrorText(error.message)
            : translate(
                'auto.components.LinearIssueWorkspace.8b5b593053',
                'Failed to update project'
              )
        )
      } finally {
        setSavingProjectId(null)
      }
    },
    [announce, handleOpenChange, issue.id, issue.workspaceId, patchLinearIssue, providerSettings]
  )

  return (
    <section className="rounded-xl border border-border/60 bg-card text-card-foreground shadow-xs">
      <div className="flex h-10 items-center gap-1 border-b border-border/50 px-4 text-sm font-medium text-muted-foreground">
        <span>{t('auto.components.LinearIssueWorkspace.b51276c8d6', 'Project')}</span>
        <ChevronDown className="size-3.5" />
      </div>
      <Popover open={open} onOpenChange={handleOpenChange}>
        <PopoverTrigger asChild>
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
        </PopoverTrigger>
        <PopoverContent className="w-72 p-2" align="start">
          <div className="space-y-2">
            <input
              value={query}
              onChange={(event) => {
                setQuery(event.target.value)
                setSettledRequest(null)
              }}
              placeholder={t('auto.components.LinearIssueWorkspace.db3f269d98', 'Search projects')}
              className="h-8 w-full rounded-md border border-input bg-background px-2 text-sm outline-none focus-visible:ring-1 focus-visible:ring-ring"
            />
            {searchFailed ? null : (
              <div className="max-h-64 overflow-y-auto scrollbar-sleek">
                {displayedLoading ? (
                  <div className="flex items-center gap-2 px-2 py-3 text-sm text-muted-foreground">
                    <LoaderCircle className="size-3.5 animate-spin" />
                    {t('auto.components.LinearIssueWorkspace.937ba6ad9a', 'Loading projects')}
                  </div>
                ) : displayedProjects.length > 0 ? (
                  displayedProjects.map((project) => (
                    <button
                      key={project.id}
                      type="button"
                      onClick={() => void handleSelectProject(project)}
                      disabled={savingProjectId !== null}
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
            )}
          </div>
        </PopoverContent>
      </Popover>
      {statusRegion}
    </section>
  )
}
