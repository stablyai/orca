import type { KeyboardEvent } from 'react'
import {
  ChevronDown,
  CircleDot,
  GitMerge,
  GitPullRequestArrow,
  GitPullRequestClosed,
  GitPullRequestDraft,
  LoaderCircle,
  Sparkles,
  Trash2
} from 'lucide-react'
import { Button } from '@/components/ui/button'
import { ButtonGroup } from '@/components/ui/button-group'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import type { PullRequestAction } from './pull-request-primary'
import type { PullRequestHeaderActions } from './use-pull-request-header-actions'

const STATUS_ICONS = {
  draft: GitPullRequestDraft,
  ready: GitPullRequestArrow,
  close: GitPullRequestClosed,
  reopen: CircleDot
} as const

const ACTION_ICONS = {
  merge: GitMerge,
  'auto-merge': GitMerge,
  queued: GitMerge,
  'delete-workspace': Trash2,
  'resolve-conflicts': Sparkles,
  'fix-checks': Sparkles,
  'resolve-comments': Sparkles
} as const

function ActionIcon({ action }: { action: PullRequestAction }): React.JSX.Element {
  const Icon = action.kind === 'status' ? STATUS_ICONS[action.item] : ACTION_ICONS[action.kind]
  return <Icon />
}

const SPIN = 'animate-spin motion-reduce:animate-none'

function ignoreHeldKey(event: KeyboardEvent): void {
  if (event.repeat && (event.key === 'Enter' || event.key === ' ')) {
    event.preventDefault()
  }
}

/** The review's one main button; the arrow's rows act at once. */
export function PullRequestPrimaryButton({
  header: { primary, busy, writing, run },
  reviewLabel,
  boundary,
  className
}: {
  header: PullRequestHeaderActions
  reviewLabel: string
  /** The panel the menu and tooltip stay inside. */
  boundary: Element | null
  className?: string
}): React.JSX.Element | null {
  const t = useTranslate()
  if (!primary) {
    return null
  }
  const { action, label, variant, tooltip, menu } = primary
  const isAgent = ['resolve-conflicts', 'fix-checks', 'resolve-comments'].includes(action.kind)
  const disabled = primary.disabled || busy === 'primary' || (writing && !isAgent)
  const button = (
    // aria-disabled keeps the button focusable, so the keyboard reaches its reason too.
    <Button
      type="button"
      variant={variant}
      size="sidebar-primary"
      className={cn('min-w-0 flex-1 aria-disabled:cursor-not-allowed', !menu && className)}
      aria-disabled={disabled || undefined}
      onKeyDown={ignoreHeldKey}
      onClick={() => !disabled && run(action)}
    >
      {busy === 'primary' ? <LoaderCircle className={SPIN} /> : <ActionIcon action={action} />}
      <span className="truncate">{label}</span>
    </Button>
  )
  const main =
    tooltip.length > 0 ? (
      <Tooltip>
        <TooltipTrigger asChild>{button}</TooltipTrigger>
        <TooltipContent
          side="bottom"
          sideOffset={4}
          collisionBoundary={boundary}
          collisionPadding={4}
          className="max-w-(--radix-tooltip-content-available-width) wrap-anywhere"
        >
          {tooltip.map((line) => (
            <div key={line}>{line}</div>
          ))}
        </TooltipContent>
      </Tooltip>
    ) : (
      button
    )
  if (!menu) {
    return main
  }
  return (
    <ButtonGroup className={className}>
      {main}
      {variant !== 'outline' && (
        <span
          aria-hidden
          className={cn(
            'w-px shrink-0',
            variant === 'merge' ? 'bg-workspace-status-review' : 'bg-primary'
          )}
        >
          <span
            className={cn(
              'block size-full',
              variant === 'merge' ? 'bg-white/25' : 'bg-primary-foreground/20'
            )}
          />
        </span>
      )}
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button
            type="button"
            variant={variant}
            size="icon-sm"
            disabled={writing || menu.length === 0}
            onKeyDown={ignoreHeldKey}
            aria-label={t(
              'auto.components.right.sidebar.HostedReviewActions.2bfaf4379c',
              'More {{value0}} actions',
              { value0: reviewLabel }
            )}
          >
            {busy === 'menu' ? (
              <LoaderCircle className={cn('size-3.5', SPIN)} />
            ) : (
              <ChevronDown className="size-3.5" />
            )}
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent
          align="end"
          collisionBoundary={boundary}
          collisionPadding={4}
          className="w-52 max-w-(--radix-dropdown-menu-content-available-width)"
        >
          {menu.map((row, index) => {
            if (row === 'separator') {
              return <DropdownMenuSeparator key={`separator-${index}`} />
            }
            return (
              <DropdownMenuItem
                key={row.label}
                variant={
                  row.action.kind === 'status' && row.action.item === 'close'
                    ? 'destructive'
                    : 'default'
                }
                disabled={row.disabled}
                onKeyDown={ignoreHeldKey}
                onSelect={() => run(row.action)}
              >
                <ActionIcon action={row.action} />
                {row.label}
              </DropdownMenuItem>
            )
          })}
        </DropdownMenuContent>
      </DropdownMenu>
    </ButtonGroup>
  )
}
