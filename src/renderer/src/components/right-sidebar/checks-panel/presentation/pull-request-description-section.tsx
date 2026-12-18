import React, { useLayoutEffect, useRef, useState } from 'react'
import { ChevronRight, LoaderCircle, Pencil } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { SkeletonBar } from '@/components/ui/skeleton-bar'
import { NativeChatMarkdown } from '@/components/native-chat/markdown/NativeChatMarkdown'
import type { CommentMarkdownExtension } from '@/components/comment-markdown/CommentMarkdown'
import { documentCommentMarkdownComponents } from '@/components/comment-markdown/comment-markdown-element-renderers'
import { observeElementResize } from '@/lib/dom/shared-resize-observer'
import { ImeTextarea } from '@/lib/text-input/ime/ime-text-field'
import { codeHostErrorText } from '@/lib/source-control/remote/code-host-error-copy'
import { readIpcErrorDetail } from '@/runtime/errors/ipc-error'
import { cn } from '@/lib/class-names'
import { useTranslate } from '@/i18n/use-translate'
import { callSidebarGitHub } from '../review-data/use-pull-request-sidebar-details'
import {
  useDelayedSkeleton,
  type SidebarDescriptionData,
  type SidebarDetailState
} from '../review-data/pull-request-sidebar-detail-state'
import type { PRInfo } from '../../../../../../shared/github/pull-requests/pull-request-types'
import type { Repo } from '../../../../../../shared/repository/repo-types'

export const PR_SIDEBAR_DESCRIPTION_COLLAPSED_KEY = 'orca:pr-sidebar-description-collapsed'

const FADE = 'animate-in fade-in duration-150 motion-reduce:animate-none'
const TOGGLE_CLS =
  '-ml-1.5 inline-flex min-w-0 cursor-pointer items-center gap-1 rounded-md px-1.5 py-1 text-left text-xs font-medium text-muted-foreground transition-colors hover:bg-accent/50 hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring'
const EDIT_AREA =
  'w-full rounded-md border border-border bg-background p-2 text-xs text-foreground outline-none focus:ring-1 focus:ring-ring'
const HOVER_EDIT =
  'can-hover:opacity-0 group-hover/desc:opacity-100 group-focus-within/desc:opacity-100'
const SHOW_MORE_BTN =
  'mt-1.5 cursor-pointer rounded-sm text-xs font-medium text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring'
const CLAMP_MASK = '[mask-image:linear-gradient(to_bottom,#000_calc(100%-36px),transparent)]'
const EDIT_BTN = { type: 'button', variant: 'ghost-muted', size: 'icon-xs' } as const
const CANCEL_BTN = { type: 'button', variant: 'ghost', size: 'xs' } as const

function readDescriptionOpen(): boolean {
  try {
    return window.localStorage.getItem(PR_SIDEBAR_DESCRIPTION_COLLAPSED_KEY) !== '1'
  } catch {
    return true
  }
}

function writeDescriptionOpen(open: boolean): void {
  try {
    window.localStorage.setItem(PR_SIDEBAR_DESCRIPTION_COLLAPSED_KEY, open ? '0' : '1')
  } catch {
    // Ignore storage errors in restricted contexts.
  }
}

// Text takes the chat's styles; images and links keep the document renderer's signed URLs and links.
const DESCRIPTION_MEDIA: CommentMarkdownExtension = {
  remarkPlugins: [],
  sanitizeAttributes: {},
  components: { img: documentCommentMarkdownComponents.img, a: documentCommentMarkdownComponents.a }
}

export function PullRequestDescriptionSection(props: {
  repo: Repo | null
  pr: PRInfo | null
  descriptionState: SidebarDetailState<SidebarDescriptionData>
  onRetry?: () => void
  onBodySaved: (nextBody: string, nextImageUrls?: Record<string, string>) => void
}): React.JSX.Element {
  const t = useTranslate()
  const [open, setOpen] = useState(readDescriptionOpen)
  const [expandState, setExpandState] = useState<{ body: string; expanded: boolean }>({
    body: '',
    expanded: false
  })
  const [overflow, setOverflow] = useState(false)
  const [draft, setDraft] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const bodyRef = useRef<HTMLDivElement | null>(null)
  const { descriptionState } = props
  const showSkeleton = useDelayedSkeleton(descriptionState.status === 'loading')
  const loadedBody = descriptionState.status === 'loaded' ? descriptionState.data.body : ''
  const bodyImageUrls =
    descriptionState.status === 'loaded' ? descriptionState.data.bodyImageUrls : undefined
  const hasBody = descriptionState.status === 'loaded' && !descriptionState.empty
  const expanded = expandState.body === loadedBody && expandState.expanded

  useLayoutEffect(() => {
    const node = bodyRef.current
    if (!open || !hasBody || draft !== null || expanded || !node) {
      return
    }
    const measure = () => setOverflow(node.scrollHeight > node.clientHeight + 1)
    measure()
    return observeElementResize(node, measure)
  }, [open, hasBody, loadedBody, draft, expanded])

  const editLbl = t('auto.components.PullRequestPage.da9aaa8bcf', 'Edit description')
  const saveErr = t('taskProviders.linear.descriptionUpdateFailed', 'Failed to update description')
  const noneLbl = t('pullRequestSidebar.noDescription', 'No description')
  const toggleOpen = () => {
    const next = !open
    setOpen(next)
    writeDescriptionOpen(next)
  }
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
  const canEdit =
    open && descriptionState.status === 'loaded' && props.repo && props.pr && draft === null
  return (
    <div className="border-t border-border px-4 py-1.5">
      <div className="group/desc flex min-h-[34px] items-center justify-between gap-1">
        <button type="button" aria-expanded={open} onClick={toggleOpen} className={TOGGLE_CLS}>
          <span>{t('auto.components.PullRequestPage.778683ec84', 'Description')}</span>
          <ChevronRight className={cn('size-3.5 transition-transform', open && 'rotate-90')} />
        </button>
        {canEdit && (
          <span className={HOVER_EDIT}>
            <Button {...EDIT_BTN} aria-label={editLbl} onClick={() => setDraft(loadedBody)}>
              <Pencil className="size-3" />
            </Button>
          </span>
        )}
      </div>
      {open && (
        <div className="pb-2 pt-1 text-xs text-foreground/90">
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
          ) : descriptionState.status === 'loading' ? (
            showSkeleton ? (
              <div
                role="status"
                aria-busy="true"
                aria-label={t('pullRequestSidebar.loadingDescriptionLabel', 'Loading description')}
                className={cn('flex flex-col gap-2 py-0.5', FADE)}
              >
                <SkeletonBar className="h-3.5 w-full" />
                <SkeletonBar className="h-3.5 w-full" />
                <SkeletonBar className="h-3.5 w-2/3" />
              </div>
            ) : (
              <div className="h-[58px]" aria-hidden="true" />
            )
          ) : descriptionState.status === 'error' ? (
            <div className={cn('flex min-h-[24px] items-center justify-between gap-2', FADE)}>
              <span className="truncate text-muted-foreground">
                {t('pullRequestSidebar.couldNotLoadDescription', "Couldn't load description")}
              </span>
              {props.onRetry && (
                <Button type="button" variant="ghost-muted" size="xs" onClick={props.onRetry}>
                  {t('pullRequestSidebar.retry', 'Retry')}
                </Button>
              )}
            </div>
          ) : hasBody ? (
            <div className={FADE}>
              <div
                ref={bodyRef}
                data-description-clamped={!expanded && overflow ? '' : undefined}
                className={cn(
                  'native-chat-appearance',
                  !expanded && 'max-h-[160px] overflow-hidden',
                  !expanded && overflow && CLAMP_MASK
                )}
                onBlur={(event) => {
                  if (document.hasFocus() && !event.currentTarget.contains(event.relatedTarget)) {
                    event.currentTarget.scrollTop = 0
                  }
                }}
              >
                <NativeChatMarkdown
                  content={loadedBody}
                  bodyImageUrls={bodyImageUrls}
                  variant="document"
                  className="text-sm"
                  chatSyntax={false}
                  extension={DESCRIPTION_MEDIA}
                />
              </div>
              {overflow || expanded ? (
                <button
                  type="button"
                  aria-expanded={expanded}
                  onClick={() => setExpandState({ body: loadedBody, expanded: !expanded })}
                  className={SHOW_MORE_BTN}
                >
                  {expanded
                    ? t('components.native-chat.eventRow.showLess', 'Show less')
                    : t('components.native-chat.eventRow.showMore', 'Show more')}
                </button>
              ) : null}
            </div>
          ) : (
            <span className={cn('text-muted-foreground', FADE)}>{noneLbl}</span>
          )}
        </div>
      )}
    </div>
  )
}
