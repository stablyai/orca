import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { CircleDot, ExternalLink, GitPullRequest, LoaderCircle, X } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import CommentMarkdown from '@/components/comment-markdown/CommentMarkdown'
import { gitHubEmojiMarkdown } from '@/components/github/github-emoji-shortcodes'
import { useAppStoreEntry } from '@/store/use-app-store-keys'
import { useGitHubTaskProjectTable } from '@/lib/work-items/github/useGitHubTaskItems'
import { gitHubSlugApiForTarget } from '@/runtime/repository-github/github-slug-owner-api'
import type { GitHubWorkItemDetails } from '../../../../../shared/github/work-items/work-item-types'
import type { GitHubItemDialogProjectOrigin } from '@/components/github-item-dialog/load-item-details/github-item-dialog-types'
import { LabelsEditor } from './LabelsEditor'
import { AssigneesEditor } from './AssigneesEditor'
import { CommentsList, NewCommentForm } from './Comments'
import { translate } from '@/i18n/i18n'
import { useTranslate } from '@/i18n/use-translate'
import { projectViewErrorMessage } from '../auth-errors/project-view-error-copy'
import { openAppHttpLink } from '@/lib/browser/navigation/app-http-link-open'
import { errorMessage } from '../../../../../shared/errors/error-message'
import { appStoreActions } from '@/store/actions'

export function SlugDialogBody({
  projectOrigin,
  sourceTarget,
  onClose
}: {
  projectOrigin: GitHubItemDialogProjectOrigin
  sourceTarget: RuntimeClientTarget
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

  const [details, setDetails] = useState<GitHubWorkItemDetails | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const requestIdRef = useRef(0)

  useEffect(() => {
    requestIdRef.current += 1
    const rid = requestIdRef.current
    setLoading(true)
    setError(null)
    setDetails(null)
    const request = gitHubSlugApiForTarget(sourceTarget).projectWorkItemDetailsBySlug({
      owner,
      repo,
      host,
      number,
      type,
      // Opening an item is a click, so it may start a stopped WSL distro.
      wakeWslDistro: true
    })
    request
      .then((res) => {
        if (rid !== requestIdRef.current) {
          return
        }
        if (res.ok) {
          setDetails(res.details)
        } else {
          setError(projectViewErrorMessage(res.error))
        }
      })
      .catch((err) => {
        if (rid !== requestIdRef.current) {
          return
        }
        setError(
          err instanceof Error
            ? err.message
            : translate('projectViews.picker.detailsFailed', 'Failed to load details')
        )
      })
      .finally(() => {
        if (rid !== requestIdRef.current) {
          return
        }
        setLoading(false)
      })
  }, [owner, repo, host, number, type, sourceTarget])

  const title = row?.content.title ?? details?.item.title ?? ''
  const url = row?.content.url ?? details?.item.url ?? null
  const Icon = type === 'pr' ? GitPullRequest : CircleDot

  const [editingTitle, setEditingTitle] = useState(false)
  const [titleDraft, setTitleDraft] = useState('')
  const [titleSaving, setTitleSaving] = useState(false)
  const titleSaveInFlightRef = useRef(false)

  const commitTitle = useCallback(async () => {
    // Why: a click-away blur during an in-flight Enter save must not send a second patch.
    if (titleSaveInFlightRef.current) {
      return
    }
    const next = titleDraft.trim()
    // Missing rows cannot be addressed; avoid mutation helpers that would only toast Row not found.
    if (!next || next === title || !row) {
      setEditingTitle(false)
      return
    }
    titleSaveInFlightRef.current = true
    setTitleSaving(true)
    try {
      const res = await patchProjectIssueOrPr(cacheKey, row.id, { title: next })
      if (res.ok) {
        setEditingTitle(false)
      } else {
        toast.error(projectViewErrorMessage(res.error))
      }
    } catch (err) {
      toast.error(errorMessage(err))
    }
    titleSaveInFlightRef.current = false
    setTitleSaving(false)
  }, [titleDraft, title, patchProjectIssueOrPr, cacheKey, row])

  const [editingBody, setEditingBody] = useState(false)
  const [bodyDraft, setBodyDraft] = useState('')
  const [bodySaving, setBodySaving] = useState(false)
  const body = details?.body ?? ''
  const commitBody = useCallback(async () => {
    if (bodyDraft === body || !row) {
      setEditingBody(false)
      return
    }
    setBodySaving(true)
    const res = await patchProjectIssueOrPr(cacheKey, row.id, { body: bodyDraft }).catch(
      (err: unknown) => {
        toast.error(errorMessage(err))
        return null
      }
    )
    setBodySaving(false)
    if (!res) {
      return
    }
    if (!res.ok) {
      toast.error(projectViewErrorMessage(res.error))
      return
    }
    setEditingBody(false)
    setDetails((prev) =>
      prev ? { ...prev, body: bodyDraft, bodyImageUrls: res.bodyImageUrls } : prev
    )
  }, [bodyDraft, body, patchProjectIssueOrPr, cacheKey, row])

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
            {editingTitle ? (
              <Input
                autoFocus
                data-project-item-title-editor
                aria-label={t('auto.components.TaskPage.16cba35bee', 'Title')}
                readOnly={titleSaving}
                value={titleDraft}
                onChange={(e) => setTitleDraft(e.target.value)}
                onBlur={() => void commitTitle()}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault()
                    void commitTitle()
                  } else if (e.key === 'Escape') {
                    e.preventDefault()
                    if (!titleSaving) {
                      setEditingTitle(false)
                    }
                  }
                }}
                className="mt-1 h-8"
              />
            ) : (
              <button
                type="button"
                disabled={!row}
                className="mt-1 text-left text-[15px] font-semibold leading-tight hover:underline disabled:cursor-not-allowed disabled:no-underline disabled:opacity-80"
                onClick={() => {
                  setTitleDraft(title)
                  setEditingTitle(true)
                }}
              >
                {title ||
                  t(
                    'auto.components.github.project.slug.dialog.SlugDialogBody.7c302f8174',
                    'Untitled'
                  )}
              </button>
            )}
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
              })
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
              })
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
              {editingBody ? (
                <div className="flex flex-col gap-2">
                  <textarea
                    autoFocus
                    aria-label={t('auto.components.GitHubItemDialog.52b20b56f7', 'Description')}
                    disabled={bodySaving}
                    value={bodyDraft}
                    onChange={(e) => setBodyDraft(e.target.value)}
                    className="min-h-[140px] w-full rounded border border-border/50 bg-background p-2 text-sm"
                  />
                  <div className="flex gap-2">
                    <Button size="sm" disabled={bodySaving} onClick={() => void commitBody()}>
                      {t(
                        'auto.components.github.project.slug.dialog.SlugDialogBody.e64f6c3eff',
                        'Save'
                      )}
                    </Button>
                    <Button
                      size="sm"
                      variant="ghost"
                      disabled={bodySaving}
                      onClick={() => setEditingBody(false)}
                    >
                      {t(
                        'auto.components.github.project.slug.dialog.SlugDialogBody.a91735d19f',
                        'Cancel'
                      )}
                    </Button>
                  </div>
                </div>
              ) : body ? (
                <button
                  type="button"
                  disabled={!row}
                  className="block w-full text-left disabled:cursor-not-allowed"
                  onClick={() => {
                    setBodyDraft(body)
                    setEditingBody(true)
                  }}
                >
                  <CommentMarkdown
                    content={body}
                    bodyImageUrls={details?.bodyImageUrls}
                    extension={gitHubEmojiMarkdown}
                    variant="document"
                  />
                </button>
              ) : (
                <button
                  type="button"
                  disabled={!row}
                  className="text-xs italic text-muted-foreground hover:underline disabled:cursor-not-allowed disabled:no-underline"
                  onClick={() => {
                    setBodyDraft('')
                    setEditingBody(true)
                  }}
                >
                  {t(
                    'auto.components.github.project.slug.dialog.SlugDialogBody.41169e41fb',
                    'Add a description…'
                  )}
                </button>
              )}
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
                onChange={(update) =>
                  setDetails((d) => (d ? { ...d, comments: update(d.comments) } : d))
                }
              />
              <NewCommentForm
                owner={owner}
                repo={repo}
                host={host}
                number={number}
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
