import React from 'react'
import { FolderMinus, House, Star, Trash2, X } from 'lucide-react'

import { ProjectPeekPopover } from '@/components/repo/project-peek/ProjectPeekPopover'
import { RepoMark } from '@/components/repo/RepoMark'
import { DetachedHeadBadge } from '@/components/source-control/DetachedHeadBadge'
import { detachedHeadTooltip } from '@/components/source-control/detached-head-labels'
import { Badge, badgeVariants } from '@/components/ui/badge'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { translate } from '@/i18n/i18n'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import type { Repo } from '#shared/repository/repo-types'
import type { WorktreeGitIdentityDisplay } from '#shared/worktree/row-display/git-identity-display'
import type { WorktreeCardController } from '../controller/use-worktree-card-controller'
import { formatSparseDirectoryPreview } from '../controller/worktree-card-model'
import { DetachedHeadIcon } from './worktree-card-glyphs'
export { WorktreeCardRuntimeHostMark } from './worktree-card-runtime-host-mark'

export function WorktreeCardRepoChip({
  repo,
  card,
  hasHoverDetails = false
}: {
  repo: Repo
  card?: IdentityBadgeProps['card']
  hasHoverDetails?: boolean
}): React.JSX.Element {
  const t = useTranslate()
  const hover = card ? identityIndicatorHoverHandlers({ card, hasHoverDetails }) : null
  const editorOpenRef = React.useRef(false)
  const handleEditorOpenChange = (open: boolean): void => {
    editorOpenRef.current = open
    // The editor replaces the card details while it's open.
    if (open) {
      hover?.onPointerEnter()
    }
  }
  return (
    <ProjectPeekPopover repo={repo} onOpenChange={handleEditorOpenChange}>
      <button
        type="button"
        aria-haspopup="dialog"
        aria-label={t('auto.components.sidebar.WorktreeCard.35ccfe2475', 'Project {{value0}}', {
          value0: repo.displayName
        })}
        data-worktree-card-identity-indicator=""
        data-window-marker-avatar=""
        // Why: the card activates on pointerdown; pressing the mark opens its editor instead.
        onPointerDown={(event) => event.stopPropagation()}
        onPointerMove={(event) => {
          // Why: moving across the card toward the open editor must not pop the card details over it.
          if (editorOpenRef.current) {
            event.stopPropagation()
          }
        }}
        onKeyDown={(event) => {
          if (event.key === 'Enter' || event.key === ' ') {
            event.stopPropagation()
          }
        }}
        onFocus={hover?.onFocus}
        className="inline-flex size-4 shrink-0 items-center justify-center rounded-[4px] outline-none focus-visible:ring-2 focus-visible:ring-ring"
      >
        <RepoMark repo={repo} />
      </button>
    </ProjectPeekPopover>
  )
}

export function WorktreeCardProjectNameBadge({
  repo,
  card,
  titleClassName,
  hasHoverDetails = false
}: {
  repo: Repo
  card: IdentityBadgeProps['card']
  titleClassName?: string
  hasHoverDetails?: boolean
}): React.JSX.Element {
  const t = useTranslate()
  const hover = identityIndicatorHoverHandlers({ card, hasHoverDetails })
  const [editorOpen, setEditorOpen] = React.useState(false)
  return (
    <Tooltip>
      <ProjectPeekPopover
        repo={repo}
        onOpenChange={(open) => {
          setEditorOpen(open)
          if (open) {
            hover.onPointerEnter()
          }
        }}
      >
        <TooltipTrigger asChild>
          <button
            type="button"
            aria-haspopup="dialog"
            aria-label={t('auto.components.sidebar.WorktreeCard.35ccfe2475', 'Project {{value0}}', {
              value0: repo.displayName
            })}
            data-worktree-card-project-name=""
            data-worktree-card-identity-indicator=""
            onPointerDown={(event) => event.stopPropagation()}
            onDoubleClick={(event) => event.stopPropagation()}
            onPointerMove={(event) => {
              if (editorOpen) {
                event.stopPropagation()
              }
            }}
            onKeyDown={(event) => {
              if (event.key === 'Enter' || event.key === ' ') {
                event.stopPropagation()
              }
            }}
            onPointerEnter={hover.onPointerEnter}
            onPointerLeave={(event) => {
              if (!editorOpen) {
                hover.onPointerLeave(event)
              }
            }}
            onFocus={hover.onFocus}
            className={cn(
              titleClassName ??
                cn(
                  badgeVariants({ variant: 'projectName' }),
                  'max-w-full has-[~[data-worktree-card-branch-slot]]:max-w-[min(100%,55cqi)]'
                ),
              'cursor-pointer outline-none hover:bg-foreground/10 focus-visible:ring-2 focus-visible:ring-ring'
            )}
          >
            <span dir="auto" className="min-w-0 truncate">
              {repo.displayName}
            </span>
          </button>
        </TooltipTrigger>
      </ProjectPeekPopover>
      <TooltipContent
        side="right"
        sideOffset={8}
        className={cn(
          (editorOpen ||
            (card.newCardStyle && hasHoverDetails && card.detailsHoverControl.hoverOpen)) &&
            'hidden'
        )}
      >
        {repo.displayName}
      </TooltipContent>
    </Tooltip>
  )
}

function primaryWorktreeTooltip(t: Translate = translate): string {
  return t(
    'auto.components.sidebar.WorktreeCard.0777de5970',
    'Primary worktree (original clone directory)'
  )
}

export type IdentityBadgeProps = {
  card: Pick<WorktreeCardController, 'newCardStyle' | 'detailsHoverControl'>
  hasHoverDetails: boolean
}

// Why: an indicator's own popup replaces the card details while hovered, then hands hover back.
export function createIndicatorHoverHandlers(
  onHoverOpenChange: (open: boolean) => void,
  hasHoverDetails: boolean
): {
  onPointerEnter: () => void
  onPointerLeave: (event: React.PointerEvent<HTMLElement>) => void
  onFocus: () => void
} {
  const closeDetails = (): void => onHoverOpenChange(false)
  const resumeDetails = (event: React.PointerEvent<HTMLElement>): void => {
    const root = event.currentTarget.closest('[data-worktree-card-hover-trigger]')
    const next = event.relatedTarget
    if (
      hasHoverDetails &&
      root &&
      next instanceof Element &&
      root.contains(next) &&
      !next.closest('[data-worktree-card-identity-indicator]') &&
      !root.querySelector(
        '[data-worktree-card-identity-indicator]:focus-visible, [data-worktree-card-identity-indicator] :focus-visible'
      )
    ) {
      onHoverOpenChange(true)
    }
  }
  return { onPointerEnter: closeDetails, onPointerLeave: resumeDetails, onFocus: closeDetails }
}

export function identityIndicatorHoverHandlers({ card, hasHoverDetails }: IdentityBadgeProps): {
  onPointerEnter: () => void
  onPointerLeave: (event: React.PointerEvent<HTMLElement>) => void
  onFocus: () => void
} {
  return createIndicatorHoverHandlers(
    card.detailsHoverControl.handleHoverOpenChange,
    hasHoverDetails
  )
}

function renderIdentityIcon(
  props: IdentityBadgeProps,
  label: string,
  icon: React.ReactNode
): React.JSX.Element {
  return (
    <span
      role="img"
      aria-label={label}
      tabIndex={0}
      data-worktree-card-identity-indicator=""
      {...identityIndicatorHoverHandlers(props)}
      className="inline-flex size-4 shrink-0 items-center justify-center rounded-sm text-muted-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring"
    >
      {icon}
    </span>
  )
}

export function WorktreeCardPrimaryBadge(props: IdentityBadgeProps): React.JSX.Element {
  const t = useTranslate()
  const { card, hasHoverDetails } = props
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        {card.newCardStyle ? (
          renderIdentityIcon(
            props,
            t('auto.components.sidebar.WorktreeCard.0d224eff10', 'Primary worktree'),
            <House className="size-3" aria-hidden="true" />
          )
        ) : (
          <Badge
            variant="outline"
            className="h-[16px] px-1.5 text-[10px] font-medium rounded shrink-0 leading-none text-foreground/70 border-foreground/20 bg-foreground/[0.06]"
          >
            {t('auto.components.sidebar.WorktreeCard.7d517f82e2', 'primary')}
          </Badge>
        )}
      </TooltipTrigger>
      <TooltipContent
        side="right"
        sideOffset={8}
        className={cn(
          card.newCardStyle && hasHoverDetails && card.detailsHoverControl.hoverOpen && 'hidden'
        )}
      >
        {primaryWorktreeTooltip(t)}
      </TooltipContent>
    </Tooltip>
  )
}

export function WorktreeCardPrimaryStar(): React.JSX.Element {
  const t = useTranslate()
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <span
          className="shrink-0 inline-flex items-center"
          aria-label={t('auto.components.sidebar.WorktreeCard.0d224eff10', 'Primary worktree')}
        >
          <Star className="size-3 fill-amber-400 text-amber-400" />
        </span>
      </TooltipTrigger>
      <TooltipContent side="right" sideOffset={8}>
        {primaryWorktreeTooltip(t)}
      </TooltipContent>
    </Tooltip>
  )
}

export function WorktreeCardSparseBadge({
  card,
  hasHoverDetails,
  directories
}: IdentityBadgeProps & {
  directories: readonly string[] | undefined
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        {card.newCardStyle ? (
          renderIdentityIcon(
            { card, hasHoverDetails },
            t('fileExplorer.root.sparseStatus', 'Sparse checkout'),
            <FolderMinus className="size-3.5" aria-hidden="true" />
          )
        ) : (
          <Badge
            variant="outline"
            className="h-[16px] px-1.5 text-[10px] font-medium rounded shrink-0 leading-none text-amber-700 dark:text-amber-300 border-amber-500/30 bg-amber-500/5"
          >
            {t('auto.components.sidebar.WorktreeCard.4f964d5e8c', 'sparse')}
          </Badge>
        )}
      </TooltipTrigger>
      <TooltipContent
        side="right"
        sideOffset={8}
        className={cn(
          'max-w-72',
          card.newCardStyle && hasHoverDetails && card.detailsHoverControl.hoverOpen && 'hidden'
        )}
      >
        <div className="space-y-1">
          {card.newCardStyle && <div>{t('fileExplorer.root.sparseStatus', 'Sparse checkout')}</div>}
          <div>
            {t(
              'auto.components.sidebar.WorktreeCard.0f33af979b',
              'Partial checkout. Files outside these paths are not on disk.'
            )}
          </div>
          {directories && directories.length > 0 ? (
            <div
              className={cn('font-mono opacity-80', card.newCardStyle ? 'text-2xs' : 'text-[11px]')}
            >
              {formatSparseDirectoryPreview([...directories], t)}
            </div>
          ) : null}
        </div>
      </TooltipContent>
    </Tooltip>
  )
}

export function WorktreeCardDetachedHeadBadge({
  card,
  hasHoverDetails,
  display
}: IdentityBadgeProps & {
  display: Extract<WorktreeGitIdentityDisplay, { kind: 'detached' }>
}): React.JSX.Element {
  const t = useTranslate()
  if (!card.newCardStyle) {
    return <DetachedHeadBadge display={display} label="sidebar" side="right" className="h-[16px]" />
  }

  const tooltip = detachedHeadTooltip(t, display.shortHead)
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        {renderIdentityIcon(
          { card, hasHoverDetails },
          tooltip,
          <DetachedHeadIcon className="size-3.5" />
        )}
      </TooltipTrigger>
      <TooltipContent
        side="right"
        sideOffset={8}
        className={cn(hasHoverDetails && card.detailsHoverControl.hoverOpen && 'hidden')}
      >
        {tooltip}
      </TooltipContent>
    </Tooltip>
  )
}

export function WorktreeCardDeleteQuickAction({
  thread,
  onPointerDown,
  onClick,
  closesTab = false
}: {
  thread: boolean
  onPointerDown: React.PointerEventHandler<HTMLButtonElement>
  onClick: React.MouseEventHandler<HTMLButtonElement>
  /** On a card that is one tab, it closes that tab. */
  closesTab?: boolean
}): React.JSX.Element {
  const t = useTranslate()
  const label = closesTab
    ? t('auto.components.tab.bar.SortableTab.95db5f2f7d', 'Close tab')
    : thread
      ? t('threads.deleteMenu', 'Delete Thread')
      : t('auto.components.sidebar.WorktreeCard.6f09f58541', 'Delete workspace')
  const Icon = closesTab ? X : Trash2
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <button
          type="button"
          data-workspace-board-preserve-open=""
          data-workspace-delete-quick-action=""
          onPointerDown={onPointerDown}
          onClick={onClick}
          className={cn(
            'absolute top-1/2 right-1.5 inline-flex size-4 -translate-y-1/2 items-center justify-center rounded bg-transparent opacity-0 transition-colors transition-opacity',
            'group-hover/worktree-card:opacity-100 group-focus-within/worktree-card:opacity-100 focus-visible:opacity-100',
            closesTab
              ? 'text-muted-foreground hover:text-foreground focus-visible:text-foreground'
              : 'text-muted-foreground hover:bg-destructive/10 hover:text-destructive focus-visible:bg-destructive/10 focus-visible:text-destructive'
          )}
          aria-label={label}
        >
          <Icon className="size-3.5" />
        </button>
      </TooltipTrigger>
      <TooltipContent side="right" sideOffset={8}>
        {label}
      </TooltipContent>
    </Tooltip>
  )
}
