import React from 'react'
import { FolderMinus, House, Star, Trash2 } from 'lucide-react'

import { ProjectPeekPopover } from '@/components/repo/project-peek/ProjectPeekPopover'
import { RepoMark } from '@/components/repo/RepoMark'
import { useAppStore } from '@/store'
import { selectWorktreesByRepo } from '@/store/workspaces/catalog/workspace-record-fields'
import { DetachedHeadBadge } from '@/components/source-control/DetachedHeadBadge'
import { Badge, badgeVariants } from '@/components/ui/badge'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { translate } from '@/i18n/i18n'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import type { Repo } from '../../../../../../shared/repository/repo-types'
import type { WorktreeGitIdentityDisplay } from '../../../../../../shared/worktree/row-display/git-identity-display'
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
  card?: IdentityBadgeProps['card'] &
    Pick<WorktreeCardController, 'inPinnedSection' | 'visibleCardTitle' | 'worktree'>
  hasHoverDetails?: boolean
}): React.JSX.Element {
  const t = useTranslate()
  const showProjectName = useAppStore((state) => {
    const worktrees = selectWorktreesByRepo(state)[repo.id]
    return (
      card?.inPinnedSection === true &&
      worktrees?.length === 1 &&
      worktrees[0]?.id === card.worktree.id &&
      card.visibleCardTitle !== repo.displayName
    )
  })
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
        className={cn(
          'inline-flex h-4 items-center rounded-[4px] outline-none focus-visible:ring-2 focus-visible:ring-ring',
          showProjectName ? 'min-w-0 max-w-[50%] gap-1' : 'w-4 shrink-0 justify-center'
        )}
      >
        <span className="inline-flex shrink-0">
          <RepoMark repo={repo} />
        </span>
        {showProjectName && (
          <span className="min-w-0 truncate text-[11px] leading-3.75 text-muted-foreground">
            {repo.displayName}
          </span>
        )}
      </button>
    </ProjectPeekPopover>
  )
}

export function WorktreeCardProjectNameBadge({
  repo,
  card,
  hasHoverDetails = false
}: {
  repo: Repo
  card: IdentityBadgeProps['card']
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
              badgeVariants({ variant: 'projectName' }),
              'max-w-full has-[~[data-worktree-card-branch-slot]]:max-w-[min(100%,55cqi)] cursor-pointer outline-none hover:bg-foreground/10 focus-visible:ring-2 focus-visible:ring-ring'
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
  if (!card.newCardStyle) {
    return <DetachedHeadBadge display={display} label="sidebar" side="right" className="h-[16px]" />
  }

  return (
    <Tooltip>
      <TooltipTrigger asChild>
        {renderIdentityIcon(
          { card, hasHoverDetails },
          display.tooltip,
          <DetachedHeadIcon className="size-3.5" />
        )}
      </TooltipTrigger>
      <TooltipContent
        side="right"
        sideOffset={8}
        className={cn(hasHoverDetails && card.detailsHoverControl.hoverOpen && 'hidden')}
      >
        {display.tooltip}
      </TooltipContent>
    </Tooltip>
  )
}

export function WorktreeCardDeleteQuickAction({
  onPointerDown,
  onClick
}: {
  onPointerDown: React.PointerEventHandler<HTMLButtonElement>
  onClick: React.MouseEventHandler<HTMLButtonElement>
}): React.JSX.Element {
  const t = useTranslate()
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
            'text-muted-foreground hover:bg-destructive/10 hover:text-destructive focus-visible:bg-destructive/10 focus-visible:text-destructive'
          )}
          aria-label={t('auto.components.sidebar.WorktreeCard.6f09f58541', 'Delete workspace')}
        >
          <Trash2 className="size-3.5" />
        </button>
      </TooltipTrigger>
      <TooltipContent side="right" sideOffset={8}>
        {t('auto.components.sidebar.WorktreeCard.6f09f58541', 'Delete workspace')}
      </TooltipContent>
    </Tooltip>
  )
}
