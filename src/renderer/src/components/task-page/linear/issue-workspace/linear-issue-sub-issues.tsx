import { useStatusAnnouncement } from '@/hooks/use-status-announcement'
import { useRequiredField } from '@/components/ui/field-error'
import { observeLinearIssueRead } from '@/store/slices/linear/linear-issue-read-lifecycle'
import {
  taskProviderErrorMessage,
  taskProviderErrorText
} from '@/lib/work-items/task-provider-error-copy'
import { ImeInput } from '@/lib/text-input/ime/ime-text-field'
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { ArrowRight, LoaderCircle, Plus } from 'lucide-react'
import { toast } from 'sonner'

import { Button } from '@/components/ui/button'
import { getLinearStateMarkerStyle } from '@/components/task-page/linear/issues/linear-state-pill-style'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { useMountedRef } from '@/hooks/useMountedRef'
import { translate } from '@/i18n/i18n'
import { useTranslate } from '@/i18n/use-translate'
import { linearCreateSubIssue } from '@/runtime/linear/runtime-linear-issue-client'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import type { LinearIssue, LinearIssueChildSummary } from '#shared/linear/issue-types'
import type { TaskSourceContext } from '#shared/work-items/task-source-context'
import { defaultScopeSource } from '@/runtime/hosts/selection/default-creation-host'
import { appStoreActions } from '@/store/actions'

function mergeLinearSubIssues(
  serverSubIssues: LinearIssueChildSummary[] | undefined,
  createdSubIssues: LinearIssueChildSummary[]
): LinearIssueChildSummary[] {
  const server = serverSubIssues ?? []
  if (createdSubIssues.length === 0) {
    return server
  }
  const serverIds = new Set(server.map((subIssue) => subIssue.id))
  return [...server, ...createdSubIssues.filter((subIssue) => !serverIds.has(subIssue.id))]
}

export function LinearIssueSubIssues({
  issue,
  onOpenIssue,
  sourceContext
}: {
  issue: LinearIssue
  onOpenIssue: (issue: LinearIssue) => void
  sourceContext?: TaskSourceContext | null
}): React.JSX.Element {
  const t = useTranslate()
  const { announce, statusRegion } = useStatusAnnouncement()
  const settings = useAppStoreKey('settings')
  const providerSettings = sourceContext ?? defaultScopeSource(settings)
  const fetchLinearIssue = appStoreActions.fetchLinearIssue
  const [open, setOpen] = useState(false)
  const [title, setTitle] = useState('')
  const titleField = useRequiredField(title)
  const [createdSubIssues, setCreatedSubIssues] = useState<LinearIssueChildSummary[]>([])
  const [submitting, setSubmitting] = useState(false)
  const [openingSubIssueId, setOpeningSubIssueId] = useState<string | null>(null)
  const openReadRef = useRef<(() => void) | null>(null)
  const openRequestIdRef = useRef(0)
  const submitInFlightRef = useRef(false)
  const mountedRef = useMountedRef()
  const subIssues = useMemo(
    () => mergeLinearSubIssues(issue.subIssues, createdSubIssues),
    [createdSubIssues, issue.subIssues]
  )
  useEffect(() => {
    setOpeningSubIssueId(null)
    return () => {
      openReadRef.current?.()
      openRequestIdRef.current += 1
    }
  }, [issue.id, sourceContext])
  const handleOpenSubIssue = useCallback(
    (subIssue: LinearIssueChildSummary) => {
      openReadRef.current?.()
      const requestId = ++openRequestIdRef.current
      setOpeningSubIssueId(subIssue.id)
      let opened = false
      let release = () => {}
      release = observeLinearIssueRead(
        fetchLinearIssue(subIssue.id, issue.workspaceId, { sourceContext }),
        () => mountedRef.current && requestId === openRequestIdRef.current,
        (lease, view) => {
          if (opened || view.kind === 'loading') {
            return
          }
          if (view.kind === 'abandoned') {
            opened = true
            setOpeningSubIssueId((previous) =>
              mountedRef.current && requestId === openRequestIdRef.current ? null : previous
            )
            release()
            return
          }
          lease.commit(view, false, (_, fullIssue) => {
            opened = true
            setOpeningSubIssueId((previous) =>
              mountedRef.current && requestId === openRequestIdRef.current ? null : previous
            )
            if (fullIssue) {
              onOpenIssue(fullIssue)
            } else {
              toast.error(
                translate(
                  'auto.components.LinearIssueWorkspace.9a1317cdd3',
                  'Failed to load sub-issue'
                )
              )
            }
            release()
            return true
          })
        }
      )
      openReadRef.current = release
      if (opened) {
        release()
      }
    },
    [fetchLinearIssue, issue.workspaceId, mountedRef, onOpenIssue, sourceContext]
  )

  const handleCreate = useCallback(() => {
    const trimmed = title.trim()
    if (submitInFlightRef.current || !titleField.validate()) {
      return
    }
    const reportFailure = (reason?: string): void => {
      const failed = translate(
        'auto.components.LinearIssueWorkspace.b25e453c9d',
        'Failed to create sub-issue'
      )
      if (mountedRef.current) {
        toast.error(reason || failed)
      } else {
        // The form is gone, so the toast carries the only copy of the typed title.
        toast.error(failed, { description: [trimmed, reason].filter(Boolean).join(' · ') })
      }
    }
    submitInFlightRef.current = true
    setSubmitting(true)
    void linearCreateSubIssue(providerSettings, {
      parentIssueId: issue.id,
      teamId: issue.team.id,
      title: trimmed,
      workspaceId: issue.workspaceId,
      projectId: issue.project?.id ?? null
    })
      .then((result) => {
        if (!result.ok) {
          reportFailure(taskProviderErrorMessage(result))
        } else if (mountedRef.current) {
          const child = {
            id: result.id,
            identifier: result.identifier,
            title: result.title || trimmed,
            url: result.url
          }
          setCreatedSubIssues((current) => {
            if (
              current.some((subIssue) => subIssue.id === child.id) ||
              issue.subIssues?.some((subIssue) => subIssue.id === child.id)
            ) {
              return current
            }
            return [...current, child]
          })
          announce(
            translate('auto.components.LinearIssueWorkspace.aeed19d003', 'Created {{value0}}', {
              value0: result.identifier
            })
          )
          setTitle('')
          setOpen(false)
        }
      })
      .catch((error) => {
        reportFailure(error instanceof Error ? taskProviderErrorText(error.message) : undefined)
      })
      .finally(() => {
        submitInFlightRef.current = false
        if (mountedRef.current) {
          setSubmitting(false)
        }
      })
  }, [announce, issue, mountedRef, providerSettings, title, titleField])

  return (
    <section className="mt-10 max-w-[820px]">
      {subIssues.length > 0 ? (
        <div className="mb-3 space-y-1">
          {subIssues.map((subIssue) => (
            <button
              key={subIssue.id}
              type="button"
              onClick={() => void handleOpenSubIssue(subIssue)}
              disabled={openingSubIssueId !== null}
              className="flex min-h-8 w-full min-w-0 items-center gap-2 rounded-md px-1.5 py-1 text-left text-sm text-muted-foreground transition hover:bg-accent hover:text-accent-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
            >
              <span className="shrink-0 font-mono text-xs">{subIssue.identifier}</span>
              <span className="min-w-0 flex-1 truncate">{subIssue.title}</span>
              {subIssue.state?.name ? (
                <span className="flex max-w-[30%] shrink-0 items-center gap-1.5 text-xs">
                  <span
                    className="size-1.5 shrink-0 rounded-full"
                    style={getLinearStateMarkerStyle(subIssue.state.color)}
                  />
                  <span className="truncate">{subIssue.state.name}</span>
                </span>
              ) : null}
              {openingSubIssueId === subIssue.id ? (
                <LoaderCircle className="size-3.5 shrink-0 animate-spin" />
              ) : (
                <ArrowRight className="size-3.5 shrink-0" />
              )}
            </button>
          ))}
        </div>
      ) : null}

      <Popover open={open} onOpenChange={setOpen}>
        <PopoverTrigger asChild>
          <button
            type="button"
            className="flex h-9 items-center gap-2 rounded-md px-1 text-sm font-medium text-muted-foreground transition hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
          >
            <Plus className="size-4" />
            <span>{t('auto.components.LinearIssueWorkspace.8c55d6696a', 'Add sub-issues')}</span>
          </button>
        </PopoverTrigger>
        <PopoverContent className="w-80 p-3" align="start">
          <div className="space-y-3">
            <ImeInput
              readOnly={submitting}
              {...titleField.props}
              value={title}
              onChange={(event) => setTitle(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'Enter') {
                  event.preventDefault()
                  void handleCreate()
                }
              }}
              placeholder={t('auto.components.LinearIssueWorkspace.c182e02de5', 'Sub-issue title')}
              className="aria-invalid:border-destructive aria-invalid:ring-destructive/20 h-9 w-full rounded-md border border-input bg-background px-3 text-sm outline-none focus-visible:ring-1 focus-visible:ring-ring"
            />
            {titleField.hint}
            <div className="flex justify-end">
              <Button size="sm" onClick={() => void handleCreate()} disabled={submitting}>
                {submitting ? <LoaderCircle className="size-3.5 animate-spin" /> : null}
                {t('auto.components.LinearIssueWorkspace.42589845bc', 'Create')}
              </Button>
            </div>
          </div>
        </PopoverContent>
      </Popover>
      {statusRegion}
    </section>
  )
}
