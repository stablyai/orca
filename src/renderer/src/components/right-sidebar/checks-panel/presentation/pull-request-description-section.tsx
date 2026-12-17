import React, { useState } from 'react'
import { ChevronRight, LoaderCircle, Pencil } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { NativeChatMarkdown } from '@/components/native-chat/markdown/NativeChatMarkdown'
import type { CommentMarkdownExtension } from '@/components/comment-markdown/CommentMarkdown'
import { documentCommentMarkdownComponents } from '@/components/comment-markdown/comment-markdown-element-renderers'
import { ImeTextarea } from '@/lib/text-input/ime/ime-text-field'
import { codeHostErrorText } from '@/lib/source-control/remote/code-host-error-copy'
import { readIpcErrorDetail } from '@/runtime/errors/ipc-error'
import { cn } from '@/lib/class-names'
import { useTranslate } from '@/i18n/use-translate'
import { callSidebarGitHub } from '../review-data/use-pull-request-sidebar-details'
import type { PRInfo } from '../../../../../../shared/github/pull-requests/pull-request-types'
import type { Repo } from '../../../../../../shared/repository/repo-types'

const TOGGLE_CLS =
  'flex min-w-0 flex-1 cursor-pointer items-center gap-2.5 rounded-md px-2 py-1 text-left text-[12px] font-medium text-muted-foreground transition-colors hover:bg-accent/40 hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring'
const EDIT_AREA =
  'w-full rounded-md border border-border bg-background p-2 text-xs text-foreground outline-none focus:ring-1 focus:ring-ring'
const HOVER_EDIT =
  'can-hover:opacity-0 group-hover/desc:opacity-100 group-focus-within/desc:opacity-100'
const EDIT_BTN = { type: 'button', variant: 'ghost-muted', size: 'icon-xs' } as const
const CANCEL_BTN = { type: 'button', variant: 'ghost', size: 'xs' } as const

// Text takes the chat's styles; images and links keep the document renderer's signed URLs and links.
const DESCRIPTION_MEDIA: CommentMarkdownExtension = {
  remarkPlugins: [],
  sanitizeAttributes: {},
  components: { img: documentCommentMarkdownComponents.img, a: documentCommentMarkdownComponents.a }
}

export function PullRequestDescriptionSection(props: {
  repo: Repo | null
  pr: PRInfo | null
  body: string | null
  bodyImageUrls?: Record<string, string>
  loading: boolean
  onBodySaved: (nextBody: string, nextImageUrls?: Record<string, string>) => void
}): React.JSX.Element {
  const t = useTranslate()
  const [open, setOpen] = useState(false)
  const [draft, setDraft] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const editLbl = t('auto.components.PullRequestPage.da9aaa8bcf', 'Edit description')
  const saveErr = t('taskProviders.linear.descriptionUpdateFailed', 'Failed to update description')
  const loadLbl = t('pullRequestSidebar.loadingDescription', 'Loading description…')
  const noneLbl = t('auto.components.PullRequestPage.c8ea6c7c4c', 'No description provided.')
  const save = () => {
    if (!props.repo || !props.pr || saving || draft === null) {
      return
    }
    setSaving(true)
    const q = { number: props.pr.number, updates: { body: draft } }
    const o = { ownerRepo: props.pr.prRepo }
    void callSidebarGitHub(props.repo, 'github.updateIssue', q, window.api.gh.updateIssue, o)
      .then((res) =>
        res.ok
          ? (props.onBodySaved(draft, res.bodyImageUrls), setDraft(null))
          : void toast.error(codeHostErrorText(res) ?? res.error)
      )
      .catch((e: unknown) => toast.error(readIpcErrorDetail(e) ?? saveErr))
      .finally(() => setSaving(false))
  }
  const cancel = () => setDraft(null)
  return (
    <div className="border-t border-border px-2 py-1.5">
      <div className="group/desc flex min-h-[34px] items-center gap-1">
        <button
          type="button"
          aria-expanded={open}
          onClick={() => setOpen((v) => !v)}
          className={TOGGLE_CLS}
        >
          <span className="flex w-4 shrink-0 items-center justify-center">
            <ChevronRight className={cn('size-3.5 transition-transform', open && 'rotate-90')} />
          </span>
          {t('auto.components.PullRequestPage.778683ec84', 'Description')}
        </button>
        {open && props.repo && props.pr && draft === null && (
          <span className={HOVER_EDIT}>
            <Button {...EDIT_BTN} aria-label={editLbl} onClick={() => setDraft(props.body ?? '')}>
              <Pencil className="size-3" />
            </Button>
          </span>
        )}
      </div>
      {open && (
        <div className="pb-2 pl-[34px] pr-2 pt-1 text-xs text-foreground/90">
          {draft !== null ? (
            <div className="space-y-1.5">
              <ImeTextarea
                autoFocus
                rows={4}
                aria-label={editLbl}
                value={draft}
                disabled={saving}
                onChange={(e) => setDraft(e.target.value)}
                onKeyDown={(e) => e.key === 'Escape' && !saving && (e.stopPropagation(), cancel())}
                className={EDIT_AREA}
              />
              <div className="flex gap-1.5">
                <Button type="button" size="xs" disabled={saving} onClick={save}>
                  {saving && <LoaderCircle className="size-3 animate-spin" />}
                  {t('auto.components.right.sidebar.ChecksPanel.2ab7fd4b6d', 'Save')}
                </Button>
                <Button {...CANCEL_BTN} disabled={saving} onClick={cancel}>
                  {t('auto.components.right.sidebar.ChecksPanel.058039787c', 'Cancel')}
                </Button>
              </div>
            </div>
          ) : props.body?.trim() ? (
            <div className="native-chat-appearance">
              <NativeChatMarkdown
                content={props.body}
                bodyImageUrls={props.bodyImageUrls}
                variant="document"
                className="text-sm"
                chatSyntax={false}
                extension={DESCRIPTION_MEDIA}
              />
            </div>
          ) : (
            <span className="text-muted-foreground">{props.loading ? loadLbl : noneLbl}</span>
          )}
        </div>
      )}
    </div>
  )
}
