import React, { useCallback, useMemo, useRef, useState } from 'react'
import { ArrowUp, LoaderCircle, Plus, Sparkles } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { cn } from '@/lib/class-names'
import { useTranslate } from '@/i18n/use-translate'
import { ImeTextarea } from '@/lib/text-input/ime/ime-text-field'
import { isImeCompositionKeyDown } from '@/lib/text-input/ime/ime-composition-keyboard-event'
import { codeHostErrorText } from '@/lib/source-control/remote/code-host-error-copy'
import { getCommentBodySubmitState } from '@/lib/source-control/review/comments/comment-body-submit-state'
import { usePRBotAuthorOverrides } from '@/lib/source-control/review/pr-bot-author-overrides'
import { useNow } from '@/lib/window-activity/use-now'
import { useGitHubTextareaImages } from '@/components/github/use-github-textarea-images'
import { useGitHubImagePending } from '@/components/github/use-github-image-uploads'
import {
  classifyCheckOutcome,
  summarizeProviderChecks
} from '../../../../../../shared/source-control/checks/provider-check-summary'
import { isBotPRComment } from '../../../../../../shared/source-control/review-comments/pr-comment-audience'
import {
  getPRCommentGroupId,
  groupPRComments,
  isResolvedPRCommentGroup,
  type PRCommentGroup
} from '../../../../../../shared/source-control/review-comments/pr-comment-groups'
import type { PRCheckDetail } from '../../../../../../shared/github/checks/check-types'
import type { PRComment } from '../../../../../../shared/github/comments/comment-types'
import type { PRInfo } from '../../../../../../shared/github/pull-requests/pull-request-types'
import type { GitHubWorkItemDetails } from '../../../../../../shared/github/work-items/work-item-types'
import type { HostedReviewInfo } from '../../../../../../shared/source-control/hosted-review/hosted-review-contracts'
import { usePRCommentsListSelection } from '../comments/pr-comments-list-selection'
import type { PRCommentsListProps } from '../comments/use-comments-list-state'
import {
  ActivityEventRow,
  groupComments,
  ReviewCommentThread,
  type ActivityEventEntry as Ev,
  type ActivityEventIcon as IconKey
} from './pull-request-review-thread'
import { usePullRequestActionTracker } from '../pull-request-sidebar-telemetry'
import { PullRequestActivitySkeleton } from './pull-request-activity-skeleton'

type Filter = 'all' | 'comments' | 'agents'
type Entry = Ev | { type: 'thread'; key: string; t: number; agent: boolean; group: PRCommentGroup }

const FOCUS = 'focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring'
const TAB = `inline-flex h-[22px] cursor-pointer items-center gap-1 rounded-[5px] px-[7px] text-xs font-medium text-muted-foreground/70 transition-colors hover:text-muted-foreground ${FOCUS}`
const SPIN = 'animate-spin motion-reduce:animate-none'
const IBTN = `inline-flex size-6 cursor-pointer items-center justify-center transition-colors disabled:pointer-events-none ${FOCUS}`
const ATTACH_CLS = `${IBTN} rounded-[5px] text-muted-foreground/70 hover:bg-accent/50 hover:text-foreground disabled:opacity-40`
const AREA =
  'min-h-[44px] w-full resize-none border-0 bg-transparent px-2.5 pb-1 pt-2 text-[12.5px] leading-[1.45] text-foreground outline-none placeholder:text-muted-foreground/70'
const COMP =
  'mt-1 flex flex-col overflow-hidden rounded-lg border border-border bg-background/60 transition-colors focus-within:border-muted-foreground/70'

function IconBtn({
  label,
  ...rest
}: React.ButtonHTMLAttributes<HTMLButtonElement> & { label: string }) {
  return <button type="button" title={label} aria-label={label} {...rest} />
}

const ms = (iso: string | null | undefined, fb: number) =>
  iso && !Number.isNaN(Date.parse(iso)) ? Date.parse(iso) : fb
const isFail = (c: PRCheckDetail) =>
  classifyCheckOutcome(c) === 'failed' && c.conclusion?.toLowerCase() !== 'cancelled'

type FeedInput = {
  review: HostedReviewInfo
  pr: PRInfo | null
  details: GitHubWorkItemDetails | null
  checks: PRCheckDetail[]
  gitLabPipelineCheck: PRCheckDetail | null
}

function buildFeed(
  { review, pr, details, checks, gitLabPipelineCheck: pipe }: FeedInput,
  comments: PRComment[],
  bots: ReadonlySet<string>,
  filter: Filter,
  t: ReturnType<typeof useTranslate>
) {
  const groups = groupPRComments(comments)
  const unresolved = groups.filter((g) => !isResolvedPRCommentGroup(g)).length
  const threads: Entry[] = groups.map((group) => {
    const list = groupComments(group)
    const time = Math.max(0, ...list.map((c) => ms(c.createdAt, 0)))
    const agent = list.some((c) => isBotPRComment(c, bots))
    return { type: 'thread', key: `t:${getPRCommentGroupId(group)}`, t: time, agent, group }
  })
  const cmp = (a: Entry, b: Entry) => b.t - a.t || a.key.localeCompare(b.key)
  if (filter === 'comments') {
    return { entries: [...threads].sort(cmp), unresolved }
  }
  const evs: Ev[] = []
  const baseT = ms(review.updatedAt, 0)
  const add = (key: string, ic: IconKey, time: number, txt: string, x?: Partial<Ev>) =>
    evs.push({ type: 'event', key, ic, t: time, txt, agent: false, ...x })
  const item = details?.item
  const author = item?.author ?? null
  const base = item?.baseRefName ?? pr?.baseRefName ?? review.baseRefName ?? null
  if (review.state === 'merged') {
    add(
      'e:m',
      'merged',
      Number.MAX_SAFE_INTEGER,
      t('pullRequestSidebar.eventMergedInto', 'Merged into'),
      { code: base }
    )
  } else if (pr?.autoMergeEnabled && pr?.mergeQueueRequired) {
    add(
      'e:q',
      'run',
      Number.MAX_SAFE_INTEGER - 1,
      t('pullRequestSidebar.eventQueued', 'Added to merge queue'),
      { agent: true }
    )
  }
  const sum = summarizeProviderChecks(checks)
  const bad = checks.find(isFail) ?? (pipe && isFail(pipe) ? pipe : null)
  const isPend = (c: PRCheckDetail) => classifyCheckOutcome(c) === 'pending'
  const run = checks.find(isPend) ?? (pipe && isPend(pipe) ? pipe : null)
  const failed = sum.failed - (sum.cancelled ?? 0) || (bad ? 1 : 0)
  const pending = sum.pending || (run ? 1 : 0)
  if (failed > 0) {
    const at = bad?.completedAt ?? null
    const txt =
      failed === 1 && bad
        ? t('pullRequestSidebar.eventFailed', 'failed')
        : t('sidebar.windowMarker.aggregateFailed', '{{count}} failed', { count: failed })
    add('e:f', 'bad', ms(at, baseT + 2), txt, {
      actor: failed === 1 ? bad?.name : null,
      at,
      agent: true
    })
  } else if (pending > 0) {
    const at = run?.startedAt ?? null
    const txt = t('pullRequestSidebar.eventChecksRunning', 'CI running {{count}} checks', {
      count: pending,
      defaultValue_one: 'CI running {{count}} check'
    })
    add('e:r', 'run', ms(at, baseT + 2), txt, { at, agent: true })
  }
  const revs = (item?.latestReviews ?? []).filter(
    (r) => r.state === 'APPROVED' || r.state === 'CHANGES_REQUESTED'
  )
  const dec = review.reviewDecision
  const revList = revs.length
    ? revs.map((r) => [r.login, r.state] as const)
    : dec === 'APPROVED' || dec === 'CHANGES_REQUESTED'
      ? [[null, dec] as const]
      : []
  for (const [actor, st] of revList) {
    const ok = st === 'APPROVED'
    const txt = actor
      ? ok
        ? t('pullRequestSidebar.eventApproved', 'approved')
        : t('pullRequestSidebar.eventRequestedChanges', 'requested changes')
      : ok
        ? t('components.native-chat.notices.autoReviewApproved', 'Approved')
        : t('auto.components.github.pr.merge.state.c606463dc2', 'Changes requested')
    add(`e:r:${actor ?? 'd'}:${st}`, ok ? 'ok' : 'bad', baseT + 1, txt, { actor })
  }
  const createdAt = item?.createdAt ?? null
  const pre = author ? t('pullRequestSidebar.eventOpenedBy', 'Opened by') : undefined
  const openTxt = author ? '' : t('pullRequestSidebar.eventOpened', 'Opened')
  add('e:open', 'pr', createdAt ? ms(createdAt, 0) - 1000 : Number.NEGATIVE_INFINITY, openTxt, {
    pre,
    actor: author,
    at: createdAt
  })
  const all: Entry[] = [...evs, ...threads]
  const out = filter === 'agents' ? all.filter((e) => e.agent) : all
  return { entries: out.sort(cmp), unresolved }
}

export function PullRequestActivitySection(
  p: PRCommentsListProps & FeedInput & { loadingSkeleton: boolean; commentsRead?: boolean }
): React.JSX.Element {
  const t = useTranslate()
  const trackAction = usePullRequestActionTracker(p.review.provider)
  const { review, pr, details, checks, gitLabPipelineCheck, comments } = p
  const { onAddComment, onResolveSelectedCommentsWithAI: onQueueAi } = p
  const [filter, setFilter] = useState<Filter>('all')
  const [body, setBody] = useState('')
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState<string | null>(null)
  const areaRef = useRef<HTMLTextAreaElement>(null)
  const fileRef = useRef<HTMLInputElement>(null)
  const imgPend = useGitHubImagePending()
  const disabled = Boolean(p.commentsDisabled || !onAddComment)
  const hasUp = Boolean(p.imageUploadAddress)
  const img = useGitHubTextareaImages(areaRef, body, setBody, {
    address: p.imageUploadAddress,
    onPending: imgPend.onPending,
    enabled: hasUp && !disabled && !busy
  })
  const { attachDrop } = img
  const setArea = useCallback(
    (n: HTMLTextAreaElement | null) => (hasUp ? attachDrop(n) : void (areaRef.current = n)),
    [attachDrop, hasUp]
  )
  const bots = usePRBotAuthorOverrides()
  const now = useNow(60_000, true)
  const sel = usePRCommentsListSelection(comments, p.selectionContextKey, p.selectionClearRequest)
  const { entries, unresolved } = useMemo(
    () =>
      buildFeed({ review, pr, details, checks, gitLabPipelineCheck }, comments, bots, filter, t),
    [review, pr, details, checks, gitLabPipelineCheck, comments, bots, filter, t]
  )
  const isMac = navigator.userAgent.includes('Mac')
  const ready =
    getCommentBodySubmitState(body).status === 'ready' && !imgPend.pending && !busy && !disabled
  const submit = () => {
    if (!ready || imgPend.pendingRef.current || !onAddComment) {
      return
    }
    setBusy(true)
    setErr(null)
    void onAddComment(body.trim())
      .then((r) => (r.ok ? setBody('') : setErr(codeHostErrorText(r) ?? r.error)))
      .catch(() =>
        setErr(
          t(
            'auto.components.right.sidebar.ChecksPanel.postCommentFailed',
            'Failed to post comment.'
          )
        )
      )
      .finally(() => setBusy(false))
  }
  const onKey = (e: React.KeyboardEvent) => {
    if ((isMac ? e.metaKey : e.ctrlKey) && e.key === 'Enter' && !isImeCompositionKeyDown(e)) {
      e.preventDefault()
      submit()
    }
  }
  const onPick = (e: React.ChangeEvent<HTMLInputElement>) => {
    if (e.target.files?.length) {
      img.attachFiles(Array.from(e.target.files))
    }
    e.target.value = ''
  }
  const emptyTxt =
    filter === 'comments'
      ? t('auto.lib.pr.comment.audience.empty.all', 'No comments yet.')
      : filter === 'agents'
        ? t('pullRequestSidebar.noAgentActivity', 'No agent activity yet.')
        : t('auto.components.GitHubItemDialog.timeline.noActivity', 'No activity yet.')
  const tabs: readonly [Filter, string][] = [
    ['all', t('auto.lib.pr.comment.audience.27ce73211c', 'All')],
    ['comments', t('auto.components.GitHubItemDialog.1506916c09', 'Comments')],
    ['agents', t('settings.shortcuts.groups.agents', 'Agents')]
  ]
  const ph =
    (disabled && p.commentsDisabledReason) ||
    t('pullRequestSidebar.leaveComment', 'Leave a comment…')
  const onToggleQueue = onQueueAi
    ? (id: string) => sel.toggleGroupSelection(id, !sel.selectedGroupIds.has(id))
    : undefined
  const qDis = p.commentsLoading || p.resolveCommentsWithAIDisabled
  const qTip = p.resolveCommentsWithAIDisabled ? p.resolveCommentsWithAIDisabledReason : undefined
  const sendCls = `${IBTN} rounded-md ${ready ? 'bg-primary text-primary-foreground hover:opacity-90' : 'bg-secondary text-muted-foreground/70'}`
  const pickFile = () => fileRef.current?.click()
  const hideEmpty =
    Boolean(p.commentsError && comments.length === 0) ||
    (filter === 'comments' && p.commentsRead === false)
  return (
    <div className="flex min-w-0 flex-col gap-2.5 border-t border-border px-4 pb-4 pt-3">
      <div className="flex min-h-6 flex-wrap items-center justify-between gap-x-2 gap-y-1.5">
        <span className="text-xs font-medium text-muted-foreground">
          {t('auto.components.GitHubItemDialog.timeline.activity', 'Activity')}
        </span>
        <div
          className="inline-flex min-w-0 flex-wrap items-center gap-0.5"
          role="group"
          aria-label={t('pullRequestSidebar.activityFilter', 'Activity filter')}
        >
          {tabs.map(([id, lbl]) => (
            <button
              key={id}
              type="button"
              aria-pressed={filter === id}
              onClick={() => {
                if (filter !== id) {
                  trackAction('activity_filter_changed', 'activity', id)
                }
                setFilter(id)
              }}
              className={cn(TAB, filter === id && 'bg-secondary text-foreground')}
            >
              {lbl}
              {id === 'comments' && unresolved > 0 && !p.loadingSkeleton && (
                <span className="tabular-nums">{unresolved}</span>
              )}
            </button>
          ))}
        </div>
      </div>
      {sel.selectedGroups.length > 0 && onQueueAi && (
        <div className="flex items-center gap-1.5">
          <span title={qTip}>
            <Button
              type="button"
              size="xs"
              disabled={qDis}
              onClick={() => onQueueAi(sel.selectedGroups)}
            >
              <Sparkles className="size-3" />
              {t('pullRequestSidebar.sendQueuedToAgent', 'Send {{count}} queued to agent', {
                count: sel.selectedGroups.length
              })}
            </Button>
          </span>
          <Button type="button" variant="ghost" size="xs" onClick={sel.clearSelection}>
            {t('browser.googleCookieClear.clear', 'Clear')}
          </Button>
        </div>
      )}
      {p.commentsError && comments.length === 0 && (
        <div role="alert" className="text-xs break-words text-destructive">
          {p.commentsError}
        </div>
      )}
      {p.loadingSkeleton ? (
        <PullRequestActivitySkeleton />
      ) : entries.length > 0 ? (
        <div className="flex min-w-0 flex-col gap-2.5">
          {entries.map((e) =>
            e.type === 'event' ? (
              <ActivityEventRow key={e.key} e={e} now={now} />
            ) : (
              <ReviewCommentThread
                {...p}
                key={e.key}
                group={e.group}
                now={now}
                isQueued={sel.selectedGroupIds.has(getPRCommentGroupId(e.group))}
                botAuthorOverrides={bots}
                onToggleQueue={onToggleQueue}
              />
            )
          )}
        </div>
      ) : hideEmpty ? null : (
        <div className="py-1 text-xs text-muted-foreground/70">{emptyTxt}</div>
      )}
      {onAddComment && (
        <div className={COMP}>
          <ImeTextarea
            ref={setArea}
            rows={2}
            value={img.value}
            disabled={disabled || busy}
            placeholder={ph}
            onChange={(e) => img.change(e.target.value)}
            onBeforeInput={img.onBeforeInput}
            onPaste={img.onPaste}
            onKeyDown={onKey}
            className={AREA}
          />
          <div className="flex items-center justify-between px-1.5 pb-1.5 pt-0.5">
            <div>
              {hasUp && (
                <>
                  <input
                    ref={fileRef}
                    type="file"
                    accept="image/*"
                    multiple
                    className="hidden"
                    onChange={onPick}
                  />
                  <IconBtn
                    label={t('pullRequestSidebar.attachImage', 'Attach image')}
                    disabled={disabled || busy}
                    onClick={pickFile}
                    className={ATTACH_CLS}
                  >
                    <Plus className="size-3.5" />
                  </IconBtn>
                </>
              )}
            </div>
            <IconBtn
              label={t('pullRequestSidebar.submitComment', 'Submit comment')}
              disabled={!ready}
              onClick={submit}
              className={sendCls}
            >
              {busy ? (
                <LoaderCircle className={cn('size-3', SPIN)} />
              ) : (
                <ArrowUp className="size-3.5" />
              )}
            </IconBtn>
          </div>
          {err && (
            <div className="border-t border-border/60 px-2.5 py-1 text-xs text-destructive">
              {err}
            </div>
          )}
        </div>
      )}
    </div>
  )
}
