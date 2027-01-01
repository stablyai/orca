import type { RuntimeClientTarget } from '#shared/remote-runtime/host-catalog/runtime-client-target'
import React, { useMemo, type RefObject } from 'react'
import { CircleDot, ExternalLink, GitPullRequest, LoaderCircle, X } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { useAppStoreEntry } from '@/store/use-app-store-keys'
import { useGitHubTaskProjectTable } from '@/lib/work-items/github/useGitHubTaskItems'
import type { GitHubItemDialogProjectOrigin } from '@/components/github-item-dialog/load-item-details/github-item-dialog-types'
import { LabelsEditor } from './LabelsEditor'
import { AssigneesEditor } from './AssigneesEditor'
import { CommentsList, NewCommentForm } from './Comments'
import { useTranslate } from '@/i18n/use-translate'
import { projectViewErrorMessage } from '@/lib/work-items/github/project-view-error-copy'
import { rejectedProjectEdit } from '../auth-errors/rejected-project-edit'
import { openAppHttpLink } from '@/lib/browser/navigation/app-http-link-open'
import { appStoreActions } from '@/store/actions'
import { useProjectItemDetails } from './use-project-item-details'
import { useProjectItemBodyEdit, useProjectItemTitleEdit } from './use-project-item-text-edit'
import { ProjectItemDescription } from './ProjectItemDescription'
import { ProjectItemTitle } from './ProjectItemTitle'
import { useCountUnsavedEdit } from './use-count-unsaved-edit'

export function SlugDialogBody({
  projectOrigin,
  sourceTarget,
  unsavedEditsRef,
  onClose
}: {
  projectOrigin: GitHubItemDialogProjectOrigin
  sourceTarget: RuntimeClientTarget
  unsavedEditsRef: RefObject<number>
  onClose: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const { owner, repo, host, number, type, cacheKey } = projectOrigin
  const patchProjectIssueOrPr = appStoreActions.patchProjectIssueOrPr
  const table = useGitHubTaskProjectTable(
    useAppStoreEntry('projectViewCache', cacheKey, (entry) => entry?.data ?? null),
    sourceTarget
  )

  // Read Project rows reactively so optimistic table edits also update the open dialog.
  const row = useMemo(() => {
    if (!table) {
      return null
    }
    return (
      table.rows.find(
        (r) =>
          r.content.number === number &&
          r.content.repository?.toLowerCase() === `${owner}/${repo}`.toLowerCase()
      ) ?? null
    )
  }, [table, owner, repo, number])

  const { details, setDetails, loading, error } = useProjectItemDetails(projectOrigin, sourceTarget)

  const title = row?.content.title ?? details?.item.title ?? ''
  const url = row?.content.url ?? details?.item.url ?? null
  const Icon = type === 'pr' ? GitPullRequest : CircleDot

  const titleEdit = useProjectItemTitleEdit({ title, row, cacheKey })

  const body = details?.body ?? ''
  const bodyEdit = useProjectItemBodyEdit({ body, row, cacheKey, setDetails })
  useCountUnsavedEdit(bodyEdit.editing && bodyEdit.draft !== body, unsavedEditsRef)

  const labels = row?.content.labels.map((l) => l.name) ?? []
  const assignees = row?.content.assignees.map((u) => u.login) ?? []

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex-none border-b border-border/60 px-4 py-3">
        <div className="flex items-start gap-2">
          <Icon className="mt-1 size-4 shrink-0 text-muted-foreground" />
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-2 text-[11px] text-muted-foreground">
              <span className="font-mono">
                {owner}/{repo}#{number}
              </span>
            </div>
            <ProjectItemTitle title={title} editable={row !== null} edit={titleEdit} />
          </div>
          <div className="flex items-center gap-1">
            {url ? (
              <Button
                variant="ghost"
                size="icon"
                className="h-7 w-7"
                onClick={(event) => openAppHttpLink(url, { event })}
                aria-label={t(
                  'auto.components.github.project.slug.dialog.SlugDialogBody.69caf40ae8',
                  'Open in GitHub'
                )}
              >
                <ExternalLink className="size-3.5" />
              </Button>
            ) : null}
            <Button
              variant="ghost"
              size="icon"
              className="h-7 w-7"
              onClick={onClose}
              aria-label={t(
                'auto.components.github.project.slug.dialog.SlugDialogBody.ae98897edf',
                'Close'
              )}
            >
              <X className="size-3.5" />
            </Button>
          </div>
        </div>
        <div className="mt-3 flex flex-wrap items-center gap-3 text-[11px]">
          <LabelsEditor
            owner={owner}
            repo={repo}
            host={host}
            selected={labels}
            disabled={!row}
            sourceTarget={sourceTarget}
            onChange={async (add, remove) => {
              if (!row) {
                return
              }
              const res = await patchProjectIssueOrPr(cacheKey, row.id, {
                ...(add.length ? { addLabels: add } : {}),
                ...(remove.length ? { removeLabels: remove } : {})
              }).catch(rejectedProjectEdit)
              if (!res.ok) {
                toast.error(projectViewErrorMessage(res.error))
              }
            }}
          />
          <AssigneesEditor
            owner={owner}
            repo={repo}
            host={host}
            selected={assignees}
            disabled={!row}
            sourceTarget={sourceTarget}
            onChange={async (add, remove) => {
              if (!row) {
                return
              }
              const res = await patchProjectIssueOrPr(cacheKey, row.id, {
                ...(add.length ? { addAssignees: add } : {}),
                ...(remove.length ? { removeAssignees: remove } : {})
              }).catch(rejectedProjectEdit)
              if (!res.ok) {
                toast.error(projectViewErrorMessage(res.error))
              }
            }}
          />
        </div>
      </div>

      <div className="flex-1 min-h-0 overflow-y-auto px-4 py-3 scrollbar-sleek">
        {loading && !details ? (
          <div className="flex items-center gap-2 text-sm text-muted-foreground">
            <LoaderCircle className="size-4 animate-spin" />{' '}
            {t('auto.components.github.project.slug.dialog.SlugDialogBody.e4ef8281e9', 'Loading…')}
          </div>
        ) : error ? (
          <div className="text-sm text-destructive wrap-anywhere">{error}</div>
        ) : details ? (
          <div className="flex flex-col gap-4">
            <section>
              <ProjectItemDescription
                body={body}
                bodyImageUrls={details.bodyImageUrls}
                editable={row !== null}
                edit={bodyEdit}
              />
            </section>
            <section className="flex flex-col gap-3">
              <h3 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                {t(
                  'auto.components.github.project.slug.dialog.SlugDialogBody.598ad6a517',
                  'Comments'
                )}
              </h3>
              <CommentsList
                owner={owner}
                repo={repo}
                host={host}
                comments={details.comments}
                sourceTarget={sourceTarget}
                unsavedEditsRef={unsavedEditsRef}
                onChange={(update) =>
                  setDetails((d) => (d ? { ...d, comments: update(d.comments) } : d))
                }
              />
              <NewCommentForm
                projectOrigin={projectOrigin}
                sourceTarget={sourceTarget}
                onAdded={(c) => setDetails((d) => (d ? { ...d, comments: [...d.comments, c] } : d))}
              />
            </section>
          </div>
        ) : null}
      </div>
    </div>
  )
}
