import { memo } from 'react'
import {
  ChevronRight,
  GitMerge,
  GitPullRequest,
  GitPullRequestClosed,
  GitPullRequestDraft
} from 'lucide-react'
import { AgentTypeIcon } from '@/components/agent/icons/agent-type-icon'
import { AgentQuestionIcon } from '@/components/agent/status/AgentQuestionIcon'
import { AgentStateDot } from '@/components/agent/status/AgentStateDot'
import { RepoIconGlyph } from '@/components/repo/repo-icon'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { cn } from '@/lib/class-names'
import { hasTextSelectionInside } from '@/lib/dom/text-selection-containment'
import {
  dashboardCardDisplayState,
  type DashboardCard
} from '../../../../../shared/agent-status/presentation/dashboard-snapshot'
import type { RepoIcon } from '../../../../../shared/repository/appearance/repo-icon'
import { translate } from '@/i18n/i18n'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import { DashboardHostBadge } from './DashboardHostBadge'
import { AgentCardLastMessages, hasAgentCardLastMessages } from './AgentCardLastMessages'

function formatStartedAgo(startedAt: number, now: number, t: Translate = translate): string {
  const seconds = Math.max(0, Math.floor((now - startedAt) / 1000))
  if (seconds < 60) {
    return t('dashboardPopout.card.time.justNow', 'just now')
  }
  const minutes = Math.floor(seconds / 60)
  if (minutes < 60) {
    return t('dashboardPopout.card.time.minutes', '{{count}}m', { count: minutes })
  }
  const hours = Math.floor(minutes / 60)
  if (hours < 24) {
    return t('dashboardPopout.card.time.hours', '{{count}}h', { count: hours })
  }
  return t('dashboardPopout.card.time.days', '{{count}}d', {
    count: Math.floor(hours / 24)
  })
}

/** Count from completion when present, otherwise start, matching the worktree sidebar. */
function displayTimestamp(card: DashboardCard): number {
  return card.finishedAt ?? card.startedAt
}

function formatSubagentCount(count: number, t: Translate = translate): string {
  return t('dashboardPopout.card.subagents', '{{count}} subagents', {
    count,
    defaultValue_one: '{{count}} subagent'
  })
}

function passiveWaitLabel(
  reason: DashboardCard['passiveWaitReason'],
  t: Translate
): string | undefined {
  switch (reason) {
    case 'subagent':
      return t('dashboardPopout.card.waitingForSubagent', 'Waiting for a subagent')
    case 'ci':
      return t('dashboardPopout.card.waitingForCi', 'Waiting for CI')
    case 'timer':
      return t('dashboardPopout.card.waitingForTimer', 'Waiting for a timer')
    case 'background':
      return t('dashboardPopout.card.waitingForBackgroundWork', 'Waiting for background work')
    case undefined:
      return undefined
  }
}

function sameSubagents(a: DashboardCard['subagents'], b: DashboardCard['subagents']): boolean {
  if (a === b) {
    return true
  }
  if (!a || !b || a.length !== b.length) {
    return false
  }
  for (let index = 0; index < a.length; index += 1) {
    if (!(index in a) || !(index in b)) {
      if (index in a !== index in b) {
        return false
      }
      continue
    }
    const subagent = a[index]
    const other = b[index]
    if (
      subagent.id !== other.id ||
      subagent.name !== other.name ||
      subagent.dotState !== other.dotState ||
      subagent.failed !== other.failed
    ) {
      return false
    }
  }
  return true
}

function sameCard(a: DashboardCard, b: DashboardCard): boolean {
  return (
    a.paneKey === b.paneKey &&
    a.ptyId === b.ptyId &&
    a.agentType === b.agentType &&
    a.bucket === b.bucket &&
    a.dotState === b.dotState &&
    a.workingMode === b.workingMode &&
    a.passiveWaitReason === b.passiveWaitReason &&
    a.verdict === b.verdict &&
    a.task === b.task &&
    a.lastUserMessage === b.lastUserMessage &&
    a.lastAgentMessage === b.lastAgentMessage &&
    a.repoId === b.repoId &&
    a.worktreeId === b.worktreeId &&
    a.tabId === b.tabId &&
    a.leafId === b.leafId &&
    a.repoName === b.repoName &&
    a.worktreeName === b.worktreeName &&
    a.hostKind === b.hostKind &&
    a.executionHostId === b.executionHostId &&
    a.hostLabel === b.hostLabel &&
    a.hasReview === b.hasReview &&
    a.review?.number === b.review?.number &&
    a.review?.state === b.review?.state &&
    sameSubagents(a.subagents, b.subagents) &&
    a.startedAt === b.startedAt &&
    a.finishedAt === b.finishedAt &&
    a.stateChangedAt === b.stateChangedAt &&
    a.unseen === b.unseen &&
    a.askSummary === b.askSummary &&
    a.conversationName === b.conversationName
  )
}

const REVIEW_PRESENTATION = {
  open: {
    icon: GitPullRequest,
    className: 'border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300'
  },
  draft: {
    icon: GitPullRequestDraft,
    className: 'border-border bg-muted/60 text-muted-foreground'
  },
  merged: {
    icon: GitMerge,
    className: 'border-violet-500/30 bg-violet-500/10 text-violet-700 dark:text-violet-300'
  },
  closed: {
    icon: GitPullRequestClosed,
    className: 'border-destructive/30 bg-destructive/10 text-destructive'
  }
} as const

function ReviewPill({ card }: { card: DashboardCard }): React.JSX.Element | null {
  const t = useTranslate()
  if (!card.review) {
    return null
  }
  const presentation = REVIEW_PRESENTATION[card.review.state]
  const Icon = presentation.icon
  const title = (() => {
    switch (card.review.state) {
      case 'open':
        return t('dashboardPopout.card.review.open', 'Open review')
      case 'draft':
        return t('dashboardPopout.card.review.draft', 'Draft review')
      case 'merged':
        return t('dashboardPopout.card.review.merged', 'Merged review')
      case 'closed':
        return t('dashboardPopout.card.review.closed', 'Closed review')
    }
  })()
  return (
    <span
      role="img"
      aria-label={`${title} #${card.review.number}`}
      className={cn(
        'inline-flex shrink-0 items-center gap-0.5 rounded-full border px-1 py-px text-[10px] leading-none tabular-nums',
        presentation.className
      )}
    >
      <Icon className="size-2.5" aria-hidden />#{card.review.number}
    </span>
  )
}

/** Compare icon values; fresh structured clones would otherwise re-render every card on each publish. */
function sameRepoIcon(a: RepoIcon | null | undefined, b: RepoIcon | null | undefined): boolean {
  if (a === b) {
    return true
  }
  if (!a || !b || a.type !== b.type) {
    return false
  }
  if (a.type === 'lucide') {
    return a.name === (b as typeof a).name
  }
  if (a.type === 'emoji') {
    return a.emoji === (b as typeof a).emoji
  }
  if (a.type === 'letters') {
    return a.text === (b as typeof a).text
  }
  const image = b as typeof a
  return a.src === image.src && a.source === image.source && a.label === image.label
}

type AgentKanbanCardProps = {
  card: DashboardCard
  /** The card repo's icon. null renders the default folder glyph. */
  repoIcon?: RepoIcon | null
  now: number
  /** Lane-owned so disclosure survives virtual unmount while scrolled away. */
  subagentsOpen: boolean
  onToggleSubagents: (paneKey: string) => void
  /** Host dialogs on the board because bucket moves remount cards and would close an embedded conversation. */
  onOpenTerminal: (card: DashboardCard) => void
}

export const AgentKanbanCard = memo(
  function AgentKanbanCard({
    card,
    repoIcon = null,
    now,
    subagentsOpen,
    onToggleSubagents,
    onOpenTerminal
  }: AgentKanbanCardProps): React.JSX.Element {
    const t = useTranslate()
    // Tint only attention and done so scan-worthy outcomes retain distinct meaning.
    const needsYou = card.bucket === 'attention'
    const displayState = dashboardCardDisplayState(card)
    const dotState = displayState === 'idle' && card.dotState === 'done' ? 'done' : displayState
    const isDone = displayState === 'done'
    const waitLabel =
      card.bucket === 'working' ? passiveWaitLabel(card.passiveWaitReason, t) : undefined
    // Prefer the conversation heading; otherwise use the worktree once and omit its duplicate footer.
    const heading = card.conversationName ?? card.worktreeName
    const worktreeInFooter = card.conversationName !== undefined

    const handleOpenClick = (event: React.MouseEvent<HTMLDivElement>): void => {
      if (hasTextSelectionInside(event.currentTarget)) {
        return
      }
      onOpenTerminal(card)
    }

    const handleOpenKeyDown = (event: React.KeyboardEvent<HTMLDivElement>): void => {
      if (
        event.target !== event.currentTarget ||
        event.repeat ||
        event.metaKey ||
        event.ctrlKey ||
        event.altKey ||
        event.shiftKey
      ) {
        return
      }
      if (event.key === 'Enter' || event.key === ' ') {
        event.preventDefault()
        onOpenTerminal(card)
      }
    }

    return (
      <div
        // Stable view-transition names animate bucket moves; escape paneKey characters forbidden in custom-ident.
        style={{ viewTransitionName: `agentcard-${card.paneKey.replace(/[^a-zA-Z0-9]/g, '-')}` }}
        className={cn(
          'group flex w-full flex-col gap-1.5 rounded-lg border p-2.5 text-left transition-colors',
          needsYou
            ? 'border-agent-question/40 bg-agent-question/[0.06] hover:border-agent-question/60 hover:bg-agent-question/10'
            : isDone
              ? 'border-emerald-500/40 bg-emerald-500/[0.06] hover:border-emerald-500/60 hover:bg-emerald-500/10'
              : 'border-border/60 bg-card hover:border-border hover:bg-accent/40'
        )}
      >
        <div
          role="button"
          tabIndex={0}
          onClick={handleOpenClick}
          onKeyDown={handleOpenKeyDown}
          className="flex w-full cursor-pointer flex-col gap-1.5 text-left select-text focus-visible:rounded-md focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
        >
          <div className="flex w-full items-center gap-1.5">
            {/* Why: a bare <svg> flex item shrinks with the row. */}
            <span className="inline-flex shrink-0">
              <AgentTypeIcon agentType={card.agentType} size={14} />
            </span>
            <span
              className={cn(
                'truncate text-[12.5px]',
                card.unseen ? 'font-semibold text-foreground' : 'font-normal text-muted-foreground'
              )}
            >
              {heading}
            </span>
            {card.askSummary ? null : (
              <AgentStateDot state={dotState} unread={card.unseen} className="ml-auto" />
            )}
          </div>

          {waitLabel ? <div className="text-2xs text-muted-foreground">{waitLabel}</div> : null}

          {hasAgentCardLastMessages(card) ? (
            <AgentCardLastMessages card={card} clamp />
          ) : card.task ? (
            <div className="line-clamp-2 w-full text-xs leading-snug text-foreground/90">
              {card.task}
            </div>
          ) : null}

          {card.askSummary ? (
            <div className="flex w-full items-start gap-1 rounded-md bg-agent-question/15 px-1.5 py-1 text-[11px] text-agent-question-text ring-1 ring-inset ring-agent-question/25">
              <AgentQuestionIcon className="mt-px size-3 shrink-0" />
              <span className="line-clamp-2">{card.askSummary}</span>
            </div>
          ) : null}
        </div>

        {card.subagents?.length ? (
          <>
            <button
              type="button"
              aria-expanded={subagentsOpen}
              onClick={() => onToggleSubagents(card.paneKey)}
              className="flex items-center gap-1 text-[10.5px] text-muted-foreground hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
            >
              {formatSubagentCount(card.subagents.length, t)}
              <ChevronRight
                className={cn('size-3 transition-transform', subagentsOpen && 'rotate-90')}
              />
            </button>
            {subagentsOpen ? (
              <div className="ml-1 flex flex-col gap-1 border-l border-border pl-2">
                {card.subagents.map((subagent) => (
                  <div
                    key={subagent.id}
                    className="flex items-center gap-1.5 py-0.5 text-[11px] text-muted-foreground"
                  >
                    <AgentStateDot state={subagent.failed ? 'failed' : subagent.dotState} />
                    <span className="truncate">{subagent.name}</span>
                  </div>
                ))}
              </div>
            ) : null}
          </>
        ) : null}

        <div
          role="button"
          tabIndex={0}
          onClick={handleOpenClick}
          onKeyDown={handleOpenKeyDown}
          className="flex w-full cursor-pointer items-center gap-2 rounded-md text-left text-[11px] text-muted-foreground select-text focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
        >
          <Tooltip>
            <TooltipTrigger asChild>
              <span
                className="inline-flex size-[18px] shrink-0 items-center justify-center rounded-[5px] bg-muted-foreground/10 text-muted-foreground transition-colors group-hover:text-foreground"
                aria-label={card.repoName}
              >
                <RepoIconGlyph repoIcon={repoIcon} className="size-3" iconClassName="size-3" />
              </span>
            </TooltipTrigger>
            <TooltipContent side="top" sideOffset={4}>
              {card.repoName}
            </TooltipContent>
          </Tooltip>
          <DashboardHostBadge
            hostKind={card.hostKind}
            executionHostId={card.executionHostId}
            hostLabel={card.hostLabel}
            className="size-[18px] rounded-[5px] bg-muted-foreground/10 transition-colors group-hover:text-foreground"
          />
          {worktreeInFooter ? <span className="truncate">{card.worktreeName}</span> : null}
          <ReviewPill card={card} />
          {displayTimestamp(card) > 0 ? (
            <span className="ml-auto shrink-0 pl-1 tabular-nums">
              {formatStartedAgo(displayTimestamp(card), now, t)}
            </span>
          ) : null}
        </div>
      </div>
    )
  },
  (previous, next) =>
    previous.onOpenTerminal === next.onOpenTerminal &&
    previous.subagentsOpen === next.subagentsOpen &&
    previous.onToggleSubagents === next.onToggleSubagents &&
    sameCard(previous.card, next.card) &&
    sameRepoIcon(previous.repoIcon, next.repoIcon) &&
    (displayTimestamp(previous.card) <= 0 ||
      formatStartedAgo(displayTimestamp(previous.card), previous.now) ===
        formatStartedAgo(displayTimestamp(next.card), next.now))
)
