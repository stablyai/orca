import React, { useState } from 'react'
import { ChevronRight, LoaderCircle, Pencil } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import CommentMarkdown from '@/components/comment-markdown/CommentMarkdown'
import { cn } from '@/lib/class-names'
import { useTranslate } from '@/i18n/use-translate'
import { callSidebarGitHub } from '../review-data/use-pull-request-sidebar-details'
import type { PRInfo } from '../../../../../../shared/github/pull-requests/pull-request-types'
import type { Repo } from '../../../../../../shared/repository/repo-types'

export function PullRequestDescriptionSection(props: {
  repo: Repo | null
  pr: PRInfo | null
  body: string | null
  bodyImageUrls?: Record<string, string>
  loading: boolean
  onBodySaved: (nextBody: string) => void
}): React.JSX.Element {
  const t = useTranslate()
  const [open, setOpen] = useState(false)
  const [draft, setDraft] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const save = () => {
    if (!props.repo || !props.pr || saving || draft === null) {
      return
    }
    setSaving(true)
    const p = {
      number: props.pr.number,
      updates: { body: draft },
      ownerRepo: props.pr.prRepo ?? undefined
    }
    void callSidebarGitHub(props.repo, 'github.updateIssue', p, window.api.gh.updateIssue)
      .then((res) =>
        res.ok ? (props.onBodySaved(draft), setDraft(null)) : void toast.error(res.error)
      )
      .finally(() => setSaving(false))
  }
  return (
    <div className="border-t border-border px-2 py-1.5">
      <div className="group/desc flex min-h-[34px] items-center gap-1">
        <button
          type="button"
          aria-expanded={open}
          onClick={() => setOpen((v) => !v)}
          className="flex min-w-0 flex-1 cursor-pointer items-center gap-2.5 rounded-md px-2 py-1 text-left text-[12px] font-medium text-muted-foreground transition-colors hover:bg-accent/40 hover:text-foreground"
        >
          <span className="flex w-4 shrink-0 items-center justify-center">
            <ChevronRight className={cn('size-3.5 transition-transform', open && 'rotate-90')} />
          </span>
          {t('auto.components.PullRequestPage.778683ec84', 'Description')}
        </button>
        {open && props.repo && props.pr && draft === null && (
          <span className="can-hover:opacity-0 group-hover/desc:opacity-100">
            <Button
              type="button"
              variant="ghost-muted"
              size="icon-xs"
              aria-label={t('auto.components.PullRequestPage.da9aaa8bcf', 'Edit description')}
              onClick={() => setDraft(props.body ?? '')}
            >
              <Pencil className="size-3" />
            </Button>
          </span>
        )}
      </div>
      {open && (
        <div className="pb-2 pl-[34px] pr-2 pt-1 text-xs text-foreground/90">
          {draft !== null ? (
            <div className="space-y-1.5">
              <textarea
                rows={4}
                value={draft}
                disabled={saving}
                onChange={(e) => setDraft(e.target.value)}
                onKeyDown={(e) => e.key === 'Escape' && setDraft(null)}
                className="w-full rounded-md border border-border bg-background p-2 text-xs text-foreground outline-none focus:ring-1 focus:ring-ring"
              />
              <div className="flex gap-1.5">
                <Button type="button" size="xs" disabled={saving} onClick={save}>
                  {saving && <LoaderCircle className="size-3 animate-spin" />}
                  {t('auto.components.right.sidebar.ChecksPanel.2ab7fd4b6d', 'Save')}
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  size="xs"
                  disabled={saving}
                  onClick={() => setDraft(null)}
                >
                  {t('auto.components.right.sidebar.ChecksPanel.058039787c', 'Cancel')}
                </Button>
              </div>
            </div>
          ) : props.body?.trim() ? (
            <CommentMarkdown content={props.body} bodyImageUrls={props.bodyImageUrls} />
          ) : (
            <span className="text-muted-foreground">
              {props.loading
                ? t('pullRequestSidebar.loadingDescription', 'Loading description…')
                : t('auto.components.PullRequestPage.c8ea6c7c4c', 'No description provided.')}
            </span>
          )}
        </div>
      )}
    </div>
  )
}
