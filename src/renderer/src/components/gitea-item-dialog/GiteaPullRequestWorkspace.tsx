import { openAppHttpLink } from '@/lib/browser/navigation/app-http-link-open'
import { useCallback, useRef, useState } from 'react'
import { newestReadOnly, refreshAfterGiteaWrite, runGiteaMutation } from './gitea-mutation'
import { ArrowRight, ExternalLink, GitPullRequest, LoaderCircle, Send, X } from 'lucide-react'
import { giteaApiFor } from '@/runtime/repository-gitea/gitea-owner-api'
import { toast } from 'sonner'
import { VisuallyHidden } from 'radix-ui'
import { GiteaPrActions } from '@/components/gitea-item-dialog/gitea-pr-actions'
import { GiteaPrMergeButton } from '@/components/gitea-item-dialog/gitea-pr-merge-button'
import { GiteaPrTitle } from '@/components/gitea-item-dialog/gitea-pr-title'
import { GiteaPrTabBody } from '@/components/gitea-item-dialog/gitea-pr-tab-body'
import { Button } from '@/components/ui/button'
import { Sheet, SheetContent, SheetDescription, SheetTitle } from '@/components/ui/sheet'
import { cn } from '@/lib/class-names'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import type {
  GiteaMergeMethod,
  GiteaPullRequestDetail,
  GiteaPullRequestUpdate,
  GiteaWorkItem
} from '../../../../shared/gitea/gitea-types'
import type { Repo } from '../../../../shared/repository/repo-types'
import type { GiteaWorkspaceSelection } from './GiteaIssueWorkspace'
import { scoped } from './gitea-pr-request-scope'
import { translate } from '@/i18n/i18n'
import { useTranslate } from '@/i18n/use-translate'
import { giteaStatusLabel } from './gitea-status-label'
import { useGiteaPrResources } from './use-gitea-pr-resources'

// On Windows the custom window controls (minimize/close) float over the
// top-right corner, so the header action buttons must clear that strip.
const isWindows = !navigator.userAgent.includes('Mac') && navigator.userAgent.includes('Windows')

type Tab = 'conversation' | 'files' | 'checks'

type GiteaPullRequestWorkspaceProps = {
  selection: GiteaWorkspaceSelection | null
  onUse: (repo: Repo, item: GiteaWorkItem) => void
  onClose: () => void
}

function GiteaPullRequestWorkspaceContent({
  selection,
  onUse,
  onClose
}: GiteaPullRequestWorkspaceProps): React.JSX.Element {
  const t = useTranslate()
  const theme = useAppStoreKey('settings', (settings) => settings?.theme)
  const isDark =
    theme === 'dark' ||
    (theme === 'system' && window.matchMedia('(prefers-color-scheme: dark)').matches)

  const [tab, setTab] = useState<Tab>('conversation')
  const [sideBySide, setSideBySide] = useState(true)
  const [commentDraft, setCommentDraft] = useState('')
  const [submitting, setSubmitting] = useState(false)
  const [merging, setMerging] = useState(false)

  const item = selection?.item ?? null
  const repo = selection?.repo ?? null
  const scope = selection?.scope ?? null

  const {
    detail,
    setDetail,
    files,
    checks,
    comments,
    setComments,
    reviewComments,
    setReviewComments,
    failedReads,
    retryRead,
    loading
  } = useGiteaPrResources(selection)
  // Overlapping refreshes after back-to-back comments: only the newest read may replace a list.
  const commentReadRef = useRef(0)
  const reviewCommentReadRef = useRef(0)
  const detailReadRef = useRef(0)

  const handleSubmitComment = useCallback(async (): Promise<void> => {
    if (!scope || !item || submitting) {
      return
    }
    const body = commentDraft.trim()
    if (!body) {
      return
    }
    setSubmitting(true)
    const added = await runGiteaMutation(
      () => giteaApiFor(scope).addIssueComment(scoped(scope, { number: item.number, body })),
      translate('auto.components.GiteaPullRequestWorkspace.f5cf34ed40', 'Failed to add comment.')
    )
    if (added) {
      setCommentDraft('')
      refreshAfterGiteaWrite(
        () => giteaApiFor(scope).issueComments(scoped(scope, { number: item.number })),
        newestReadOnly(commentReadRef, setComments),
        translate(
          'auto.components.GiteaPullRequestWorkspace.commentRefreshFailed',
          'Comment added. Refresh to see it.'
        )
      )
    }
    setSubmitting(false)
  }, [commentDraft, item, scope, submitting, setComments])

  const refreshDetail = useCallback(async (): Promise<void> => {
    if (!scope || !item) {
      return
    }
    // Awaited so edit controls stay locked; a stale read never replaces a newer one or a merge.
    const apply = newestReadOnly(detailReadRef, (next: GiteaPullRequestDetail | null) => {
      if (next) {
        setDetail((prev) => (prev?.state === 'merged' ? prev : next))
      }
    })
    await giteaApiFor(scope)
      .prDetail(scoped(scope, { number: item.number }))
      .then(apply, () =>
        toast.error(
          translate(
            'auto.components.GiteaPullRequestWorkspace.detailRefreshFailed',
            'Saved. Refresh to see the change.'
          )
        )
      )
  }, [item, scope, setDetail])

  const saveUpdate = useCallback(
    async (updates: GiteaPullRequestUpdate): Promise<boolean> => {
      if (!scope || !item) {
        return false
      }
      const saved = await runGiteaMutation(
        () => giteaApiFor(scope).prUpdate(scoped(scope, { number: item.number, updates })),
        translate('auto.components.gitea.pr.actions.updateFailed', 'Failed to update pull request.')
      )
      if (saved) {
        await refreshDetail()
      }
      return saved
    },
    [item, refreshDetail, scope]
  )

  const handleMerge = useCallback(
    async (method: GiteaMergeMethod): Promise<void> => {
      if (!scope || !item || merging) {
        return
      }
      setMerging(true)
      const merged = await runGiteaMutation(
        () => giteaApiFor(scope).prMerge(scoped(scope, { number: item.number, method })),
        translate('auto.components.GiteaPullRequestWorkspace.d93415a77d', 'Failed to merge.')
      )
      setMerging(false)
      if (merged) {
        toast.success(
          translate('auto.components.GiteaPullRequestWorkspace.22f9c29c9b', 'Pull request merged.')
        )
        detailReadRef.current += 1
        setDetail((prev) => (prev ? { ...prev, state: 'merged', merged: true } : prev))
      }
    },
    [item, merging, scope, setDetail]
  )

  const handleAddReviewComment = useCallback(
    async (path: string, line: number, body: string): Promise<boolean> => {
      if (!scope || !item) {
        return false
      }
      // Once Gitea accepts the review, a failed refresh must not report it failed: a retry would post it twice.
      const added = await runGiteaMutation(
        () =>
          giteaApiFor(scope).prAddReviewComment(
            scoped(scope, { number: item.number, path, line, body })
          ),
        translate(
          'auto.components.GiteaPullRequestWorkspace.c7c84081fc',
          'Failed to add review comment.'
        )
      )
      if (added) {
        refreshAfterGiteaWrite(
          () => giteaApiFor(scope).prReviewComments(scoped(scope, { number: item.number })),
          newestReadOnly(reviewCommentReadRef, setReviewComments),
          translate(
            'auto.components.GiteaPullRequestWorkspace.commentRefreshFailed',
            'Comment added. Refresh to see it.'
          )
        )
      }
      return added
    },
    [item, scope, setReviewComments]
  )

  const state = detail?.state ?? (item?.state === 'merged' ? 'merged' : item?.state) ?? 'open'
  const body = detail?.body
  const tabs: { id: Tab; label: string; count?: number }[] = [
    {
      id: 'conversation',
      label: t('auto.components.GiteaPullRequestWorkspace.f51240a59a', 'Conversation')
    },
    {
      id: 'files',
      label: t('auto.components.GiteaPullRequestWorkspace.4f4abe43ab', 'Files'),
      count: files.length
    },
    {
      id: 'checks',
      label: t('auto.components.GiteaPullRequestWorkspace.95a6c97ba6', 'Checks'),
      count: checks?.length ?? 0
    }
  ]

  return (
    <Sheet open={selection !== null} onOpenChange={(open) => !open && onClose()}>
      <SheetContent
        side="right"
        showCloseButton={false}
        className="w-[min(96vw,1040px)] sm:max-w-[1040px]"
        onOpenAutoFocus={(event) => event.preventDefault()}
      >
        <VisuallyHidden.Root asChild>
          <SheetTitle>
            {item?.title ??
              t('auto.components.GiteaPullRequestWorkspace.8e44409da0', 'Gitea pull request')}
          </SheetTitle>
        </VisuallyHidden.Root>
        <VisuallyHidden.Root asChild>
          <SheetDescription>
            {t(
              'auto.components.GiteaPullRequestWorkspace.0a432f2c1a',
              'Review files, checks, and conversation, then merge or start work.'
            )}
          </SheetDescription>
        </VisuallyHidden.Root>

        {selection && item && repo && scope ? (
          <div className="flex h-full min-h-0 flex-col overflow-hidden bg-background">
            <div className="flex-none border-b border-border/50 bg-muted/30 px-4 py-3">
              <div className={cn('flex items-start gap-2', isWindows && 'pr-[140px]')}>
                <Button
                  variant="ghost"
                  size="icon-sm"
                  className="shrink-0"
                  onClick={onClose}
                  aria-label={t('auto.components.GiteaPullRequestWorkspace.5fa5ec9fff', 'Close')}
                >
                  <X className="size-4" />
                </Button>
                <Button
                  onClick={() => onUse(repo, { ...item, title: detail?.title ?? item.title })}
                  className="shrink-0"
                  size="sm"
                >
                  {t('auto.components.GiteaPullRequestWorkspace.f88c7cf08c', 'Start workspace')}
                  <ArrowRight className="size-4" />
                </Button>
                <Button
                  variant="ghost"
                  size="icon-sm"
                  className="shrink-0"
                  onClick={(event) => openAppHttpLink(item.url, { event })}
                  aria-label={t(
                    'auto.components.GiteaPullRequestWorkspace.9813b44d73',
                    'Open in Gitea'
                  )}
                >
                  <ExternalLink className="size-4" />
                </Button>
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[11px] text-muted-foreground">
                    <GitPullRequest className="size-3.5 text-muted-foreground" />
                    <span className="font-mono">#{item.number}</span>
                    {detail ? (
                      <span className="font-mono">
                        {detail.headBranch} → {detail.baseBranch}
                      </span>
                    ) : null}
                    <span
                      className={cn(
                        'rounded-full px-2 py-0.5 text-[10px] font-medium capitalize',
                        state === 'merged'
                          ? 'bg-ai-action-accent/15 text-ai-action-accent'
                          : state === 'open'
                            ? 'bg-status-success/15 text-status-success'
                            : 'bg-muted text-muted-foreground'
                      )}
                    >
                      {giteaStatusLabel(state)}
                    </span>
                    {loading ? <LoaderCircle className="size-3 animate-spin" /> : null}
                  </div>
                  <GiteaPrTitle
                    title={detail?.title ?? item.title}
                    editable={detail !== null && state !== 'merged'}
                    onSave={(title) => saveUpdate({ title })}
                  />
                </div>
              </div>
              <div className="mt-2 flex items-center gap-1">
                {tabs.map((entry) => (
                  <button
                    key={entry.id}
                    type="button"
                    onClick={() => setTab(entry.id)}
                    className={cn(
                      'rounded-md px-2.5 py-1 text-xs transition',
                      tab === entry.id
                        ? 'bg-foreground/90 text-background'
                        : 'text-muted-foreground hover:bg-muted/50 hover:text-foreground'
                    )}
                  >
                    {entry.label}
                    {typeof entry.count === 'number' && entry.count > 0 ? (
                      <span className="ml-1 opacity-70">{entry.count}</span>
                    ) : null}
                  </button>
                ))}
                <div className="ml-auto flex items-center gap-1">
                  <GiteaPrActions
                    scope={scope}
                    number={item.number}
                    detail={detail}
                    onChanged={refreshDetail}
                  />
                  {state === 'open' ? (
                    <GiteaPrMergeButton
                      mergeable={detail?.mergeable}
                      merging={merging}
                      onMerge={(method) => void handleMerge(method)}
                    />
                  ) : null}
                </div>
              </div>
            </div>

            <div className="min-h-0 flex-1 overflow-y-auto scrollbar-sleek">
              <GiteaPrTabBody
                tab={tab}
                body={body}
                bodyEditable={detail !== null}
                onSaveBody={(nextBody) => saveUpdate({ body: nextBody })}
                comments={comments}
                files={files}
                totalChangedFiles={detail?.changedFiles}
                checks={checks}
                scope={scope}
                baseSha={detail?.baseSha ?? ''}
                headSha={detail?.headSha ?? ''}
                isDark={Boolean(isDark)}
                sideBySide={sideBySide}
                onToggleSideBySide={() => setSideBySide((value) => !value)}
                reviewComments={reviewComments}
                onAddReviewComment={handleAddReviewComment}
                failedReads={failedReads}
                onRetryRead={retryRead}
              />
            </div>

            {tab === 'conversation' ? (
              <div className="flex-none border-t border-border/50 bg-background px-3 py-3">
                <div className="flex gap-2">
                  <textarea
                    value={commentDraft}
                    onChange={(event) => setCommentDraft(event.target.value)}
                    placeholder={t(
                      'auto.components.GiteaPullRequestWorkspace.ddc99ed766',
                      'Add a comment...'
                    )}
                    rows={2}
                    disabled={submitting}
                    className="min-h-10 flex-1 resize-none rounded-md border border-input bg-transparent px-3 py-2 text-sm outline-none placeholder:text-muted-foreground focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50"
                  />
                  <Button
                    onClick={() => void handleSubmitComment()}
                    disabled={!commentDraft.trim() || submitting}
                    className="self-end"
                  >
                    {submitting ? (
                      <LoaderCircle className="size-4 animate-spin" />
                    ) : (
                      <Send className="size-4" />
                    )}
                    {t('auto.components.GiteaPullRequestWorkspace.d646ddef48', 'Comment')}
                  </Button>
                </div>
              </div>
            ) : null}
          </div>
        ) : null}
      </SheetContent>
    </Sheet>
  )
}

export function GiteaPullRequestWorkspace(
  props: GiteaPullRequestWorkspaceProps
): React.JSX.Element {
  const selection = props.selection
  const key = selection
    ? `${selection.repo.id}:${selection.item.number}:${JSON.stringify(selection.scope)}`
    : 'closed'
  return <GiteaPullRequestWorkspaceContent key={key} {...props} />
}
