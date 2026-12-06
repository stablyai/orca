import type { PRCommentGroupActionState } from '@/lib/source-control/review/comments/pr-comment-action-state'
import { cn } from '@/lib/class-names'

/** PR comment sidebar typography and layout variants. */
export type PRCommentPresentationVariant = 'flat' | 'cards' | 'focus'

export const DEFAULT_PR_COMMENT_PRESENTATION_VARIANT: PRCommentPresentationVariant = 'cards'

const STORAGE_KEY = 'orca:pr-comment-presentation'

export type PRCommentPresentationClasses = {
  variant: PRCommentPresentationVariant
  useCardLayout: boolean
  list: string
  group: string
  groupStandalone: string
  groupThread: string
  commentRow: string
  commentRowReply: string
  commentHeader: string
  commentHeaderReply: string
  commentBody: string
  commentBodyReply: string
  commentBodyMarkdown: string
  author: string
  authorResolved: string
  avatar: string
  avatarReply: string
  botBadge: string
  pathBadge: string
  time: string
  resolvedContainer: string
  repliesContainer: string
  resolvedSection: string
  resolvedSectionTrigger: string
  resolvedSectionContent: string
  sectionHeader: string
  sectionHeaderLabel: string
  sectionCount: string
  audienceTabs: string
  audienceTab: string
  audienceTabActive: string
  sectionTriageLabel: string
  statusBadgeResolved: string
  statusBadgeQueued: string
  commentHeaderPrimary: string
  commentHeaderMeta: string
  /** Indents the card meta row when a selection checkbox precedes the avatar. */
  commentHeaderMetaWithSelection: string
  groupOpen: string
  groupQueued: string
  groupResolved: string
}

export function getPRCommentGroupSurfaceClasses(
  presentation: PRCommentPresentationClasses,
  actionState: PRCommentGroupActionState,
  options?: { queued?: boolean }
): string {
  const classes = [presentation.group]
  if (options?.queued) {
    classes.push(presentation.groupQueued)
    // Queued checkboxes already lead the card; adding an open rail crowds the edge.
    return classes.join(' ')
  }
  if (actionState === 'open' && presentation.groupOpen) {
    classes.push(presentation.groupOpen)
  } else if (actionState === 'resolved') {
    classes.push(presentation.groupResolved)
  }
  return classes.join(' ')
}

// Restore block flow locally; other compact-markdown consumers retain dense inline layout.
const MARKDOWN_BASE = cn(
  'break-words space-y-2',
  // Space all top-level blocks without universal `> * + *`; details/div elements between paragraphs would break adjacent-paragraph spacing.
  '[&_.comment-md-p]:block [&_.comment-md-p+.comment-md-p]:mt-2 [&>.comment-md-p]:mt-2 [&>.comment-md-p:first-child]:mt-0',
  '[&>.comment-md-h:not(:last-child)]:mb-2 [&>:is(pre,ul,ol,blockquote,hr,div):not(:last-child)]:mb-2 [&_details]:my-2',
  '[&_.comment-md-h]:mt-4 [&_.comment-md-h]:mb-1 [&_.comment-md-h]:block [&_.comment-md-h]:leading-tight [&_.comment-md-h:first-child]:mt-0',
  // Match document headings at 18/16/15px over the 13px body so heading hierarchy stays visible.
  '[&_.comment-md-h1]:text-[18px] [&_.comment-md-h2]:text-[16px] [&_.comment-md-h3]:text-[15px]',
  // Promote bold-then-break bot section titles while preserving inline emphasis.
  '[&_.comment-md-p>strong:first-child:has(+br)]:mt-3 [&_.comment-md-p>strong:first-child:has(+br)]:mb-0.5 [&_.comment-md-p>strong:first-child:has(+br)]:block [&_.comment-md-p>strong:first-child:has(+br)]:text-[15px] [&_.comment-md-p>strong:first-child:has(+br)]:leading-tight',
  '[&_.comment-md-p:first-child>strong:first-child:has(+br)]:mt-0',
  // The label's own <br> would double the break once it is block-level.
  '[&_.comment-md-p>strong:first-child:has(+br)+br]:hidden',
  // Override compact's 10px code/table sizes; 0.92em matches the document inline-code ratio.
  '[&_code]:text-[0.92em] [&_pre]:text-xs [&_pre_code]:text-[1em] [&_table]:text-[12px]',
  // Use absolute caption sizes because nested sub/sup percentages compound into illegible text.
  '[&_sub]:text-[11px] [&_sup]:text-[11px]',
  // Nested sub wrappers compound image/icon offsets; preserve real subscripts.
  '[&_sub:has(img,svg)]:bottom-0 [&_sub:has(img,svg)]:align-middle',
  '[&_sup:has(img,svg)]:top-0 [&_sup:has(img,svg)]:align-middle',
  '[&_pre]:max-h-none [&_pre]:max-w-full [&_pre]:whitespace-pre-wrap',
  '[&_table]:w-full [&_table]:max-w-full'
)

// Light canvas/card whites need surface contrast; overflow-clip prevents focused actions scrolling rounded cards.
const COMMENT_CARD_SURFACE =
  'overflow-clip rounded-lg border border-border bg-secondary shadow-xs dark:bg-card dark:shadow-none'

const COMMENT_CARD_DIVIDER = 'border-border dark:border-border/60'

// Give placeholder avatars contrast against light-mode secondary cards.
const COMMENT_AVATAR =
  'shrink-0 rounded-full border border-border bg-background object-cover shadow-xs dark:shadow-none'

const RESOLVED_SECTION_LABEL =
  'text-[11px] font-semibold uppercase tracking-wider text-muted-foreground'

// Match document body text across review surfaces and leave room for a visible heading scale.
const CARD_COMMENT_BODY_SIZE = 'text-[13px] leading-relaxed'
const CARD_COMMENT_AUTHOR_SIZE = 'text-[13px]'
const CARD_COMMENT_LIST_GAP = 'gap-2'
const CARD_COMMENT_BODY_PADDING = 'px-4 py-2.5'
const CARD_COMMENT_HEADER_PADDING = 'px-3 py-2'
const CARD_COMMENT_META_INDENT = 'pl-7'
const CARD_COMMENT_META_SELECTION_INDENT = 'pl-[3.25rem]'

const RESOLVED_SECTION_TRIGGER = cn(
  RESOLVED_SECTION_LABEL,
  'rounded-none border-0 bg-transparent px-3 py-2 shadow-none hover:bg-accent/40 hover:text-foreground hover:no-underline'
)

function isVariant(value: string | null): value is PRCommentPresentationVariant {
  return value === 'flat' || value === 'cards' || value === 'focus'
}

/** Dev override: localStorage.setItem('orca:pr-comment-presentation', 'cards' | 'flat' | 'focus'). */
export function resolvePRCommentPresentationVariant(): PRCommentPresentationVariant {
  if (typeof window === 'undefined') {
    return DEFAULT_PR_COMMENT_PRESENTATION_VARIANT
  }
  const stored = window.localStorage.getItem(STORAGE_KEY)
  if (isVariant(stored)) {
    return stored
  }
  return DEFAULT_PR_COMMENT_PRESENTATION_VARIANT
}

export function getPRCommentPresentationClasses(
  variant: PRCommentPresentationVariant = resolvePRCommentPresentationVariant()
): PRCommentPresentationClasses {
  if (variant === 'flat') {
    return {
      variant,
      useCardLayout: false,
      list: 'py-1',
      group: 'py-0.5',
      groupStandalone: '',
      groupThread: 'py-0.5',
      commentRow: 'py-1.5 px-3 transition-colors hover:bg-accent/40',
      commentRowReply: 'pl-7 pr-3',
      commentHeader: 'flex min-w-0 items-center gap-1.5',
      commentHeaderReply: 'flex min-w-0 items-center gap-1.5',
      commentBody: 'mt-1 pl-[22px] text-[11px] leading-snug text-muted-foreground',
      commentBodyReply: 'mt-1 pl-5 text-[11px] leading-snug text-muted-foreground',
      commentBodyMarkdown: MARKDOWN_BASE,
      author: 'shrink-0 text-[11px] font-semibold text-foreground',
      authorResolved: 'text-muted-foreground',
      avatar: `size-4 ${COMMENT_AVATAR}`,
      avatarReply: `size-3.5 ${COMMENT_AVATAR}`,
      botBadge:
        'shrink-0 rounded border border-border bg-accent/40 px-1 py-px text-[9px] font-medium uppercase tracking-wide text-muted-foreground',
      pathBadge: 'min-w-0 flex-1 truncate text-[10px] font-mono text-muted-foreground/60',
      time: 'hidden',
      resolvedContainer: 'opacity-50',
      repliesContainer: 'ml-3 border-l-2 border-border/50',
      resolvedSection: 'mt-1 border-t border-border pt-1',
      resolvedSectionTrigger: RESOLVED_SECTION_TRIGGER,
      resolvedSectionContent: 'flex flex-col gap-2 pb-1 pt-1',
      sectionHeader: 'flex flex-col gap-2.5 border-b border-border px-3 py-2.5',
      sectionHeaderLabel: 'text-[11px] font-medium text-foreground',
      sectionCount: 'text-[10px] text-muted-foreground',
      audienceTabs: 'grid grid-cols-3 rounded-md border border-border bg-background p-0.5',
      audienceTab:
        'flex h-7 items-center justify-center gap-1 rounded-md px-1.5 text-[11px] font-medium text-muted-foreground transition-colors',
      audienceTabActive: 'bg-muted text-foreground',
      sectionTriageLabel: cn('px-3 pt-2', RESOLVED_SECTION_LABEL),
      statusBadgeResolved:
        'shrink-0 rounded border border-border bg-muted px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-muted-foreground',
      statusBadgeQueued:
        'shrink-0 rounded border border-ring/40 bg-accent px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-foreground',
      commentHeaderPrimary: 'flex min-w-0 items-center gap-1.5',
      commentHeaderMeta: '',
      commentHeaderMetaWithSelection: '',
      groupOpen: 'border-l-2 border-l-status-success',
      groupQueued: 'ring-1 ring-ring/50',
      groupResolved: ''
    }
  }

  return {
    variant,
    useCardLayout: true,
    list: `flex flex-col ${CARD_COMMENT_LIST_GAP} px-3 py-2`,
    group: COMMENT_CARD_SURFACE,
    groupStandalone: '',
    groupThread: '',
    commentRow: 'group/comment',
    // Nest replies with indentation and a rail like GitHub threads.
    commentRowReply: `border-t ${COMMENT_CARD_DIVIDER} bg-muted/25 pl-3 dark:bg-muted/10`,
    commentHeader: `flex flex-col gap-1 border-b ${COMMENT_CARD_DIVIDER} ${CARD_COMMENT_HEADER_PADDING}`,
    commentHeaderReply: `flex min-w-0 items-center gap-2 ${CARD_COMMENT_HEADER_PADDING}`,
    commentBody: `${CARD_COMMENT_BODY_PADDING} ${CARD_COMMENT_BODY_SIZE} text-foreground`,
    commentBodyReply: `${CARD_COMMENT_BODY_PADDING} ${CARD_COMMENT_BODY_SIZE} text-foreground`,
    commentBodyMarkdown: MARKDOWN_BASE,
    author: `min-w-0 flex-1 truncate ${CARD_COMMENT_AUTHOR_SIZE} font-semibold text-foreground`,
    authorResolved: 'text-muted-foreground',
    avatar: `size-5 ${COMMENT_AVATAR}`,
    avatarReply: `size-4 ${COMMENT_AVATAR}`,
    botBadge:
      'shrink-0 rounded border border-border bg-muted px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-muted-foreground',
    pathBadge: 'min-w-0 max-w-full truncate font-mono text-muted-foreground',
    time: 'shrink-0 text-[11px] text-muted-foreground',
    resolvedContainer: 'opacity-60',
    repliesContainer: 'ml-3 flex flex-col border-l-2 border-border/50',
    resolvedSection: 'mt-1 border-t border-border pt-1',
    resolvedSectionTrigger: RESOLVED_SECTION_TRIGGER,
    resolvedSectionContent: 'flex flex-col gap-2 pb-1 pt-1',
    sectionHeader: 'flex flex-col gap-2.5 border-b border-border px-3 py-2.5',
    sectionHeaderLabel: 'text-[11px] font-semibold uppercase tracking-wider text-muted-foreground',
    sectionCount:
      'rounded-full border border-border bg-muted px-1.5 py-px text-[10px] font-semibold tabular-nums text-muted-foreground',
    audienceTabs: 'grid grid-cols-3 rounded-md border border-border bg-background p-0.5',
    audienceTab:
      'flex h-7 items-center justify-center gap-1 rounded-md px-1.5 text-[11px] font-medium text-muted-foreground transition-colors',
    audienceTabActive: 'bg-muted text-foreground shadow-xs',
    sectionTriageLabel: cn('px-3 pt-1', RESOLVED_SECTION_LABEL),
    statusBadgeResolved:
      'shrink-0 rounded border border-border bg-muted px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-muted-foreground',
    statusBadgeQueued:
      'shrink-0 rounded border border-ring/40 bg-accent px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-foreground',
    commentHeaderPrimary: 'flex min-w-0 items-center gap-2',
    commentHeaderMeta: cn(
      CARD_COMMENT_META_INDENT,
      'flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-[11px] text-muted-foreground'
    ),
    // Account for the 16px checkbox and gap before the avatar/meta indent.
    commentHeaderMetaWithSelection: cn(
      CARD_COMMENT_META_SELECTION_INDENT,
      'flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-[11px] text-muted-foreground'
    ),
    // The status badge already marks open threads; omit a redundant green rail.
    groupOpen: '',
    groupQueued: 'ring-1 ring-ring/50',
    groupResolved: ''
  }
}
