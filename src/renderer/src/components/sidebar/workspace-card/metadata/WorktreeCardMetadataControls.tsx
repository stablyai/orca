import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { Plus } from 'lucide-react'
import { useTranslate } from '@/i18n/use-translate'
import { openAppHttpLinkFromAnchor } from '@/lib/browser/navigation/app-http-link-open'

function AddReferenceAction({
  onClick
}: {
  onClick?: (event: React.MouseEvent) => void
}): React.JSX.Element | null {
  const t = useTranslate()
  if (!onClick) {
    return null
  }
  return (
    <MetadataActionIcon
      label={t('workspace.links.addReference', 'Add reference')}
      onClick={onClick}
    >
      <Plus className="size-3" />
    </MetadataActionIcon>
  )
}

export function MetaIconBadge({
  label,
  children
}: {
  label: string
  children: React.ReactNode
}): React.JSX.Element {
  return (
    <span className="inline-flex size-3.5 shrink-0 items-center justify-center text-muted-foreground/70 [&>svg]:size-3.5">
      {children}
      <span className="sr-only">{label}</span>
    </span>
  )
}

export function DetailHeader({
  icon,
  label,
  count,
  actions,
  onAddReference
}: {
  icon: React.ReactNode
  label: string
  count?: number
  actions?: React.ReactNode
  onAddReference?: (event: React.MouseEvent) => void
}): React.JSX.Element {
  return (
    <div
      data-worktree-detail-heading=""
      className="flex min-h-5 items-center justify-between gap-2"
    >
      <div className="flex min-w-0 items-center gap-2 text-2xs font-semibold text-muted-foreground">
        <span className="inline-flex size-3.5 shrink-0 items-center justify-center">{icon}</span>
        <span className="flex min-w-0 items-baseline">
          <span className="truncate">{label}</span>
          {count ? <span className="shrink-0 whitespace-pre tabular-nums"> · {count}</span> : null}
        </span>
      </div>
      {actions || onAddReference ? (
        <div
          data-worktree-detail-actions="header"
          className="-my-0.5 -me-0.5 flex shrink-0 items-center gap-0.5 text-muted-foreground"
        >
          {actions}
          <AddReferenceAction onClick={onAddReference} />
        </div>
      ) : null}
    </div>
  )
}

export function MetadataActionIcon({
  label,
  href,
  workspaceId,
  onClick,
  tooltip = true,
  children
}: {
  label: string
  href?: string
  /** False when a details hover over the icon replaces the tooltip. */
  tooltip?: boolean
  /** The card's workspace hosts the link, not whichever one is selected. */
  workspaceId?: string
  onClick?: (event: React.MouseEvent<HTMLButtonElement>) => void
  children: React.ReactNode
}): React.JSX.Element {
  const trigger = href ? (
    <Button asChild variant="ghost" size="icon-xs" className="size-6">
      <a
        href={href}
        target="_blank"
        rel="noreferrer"
        aria-label={label}
        onClick={(event) => {
          event.stopPropagation()
          openAppHttpLinkFromAnchor(event, workspaceId)
        }}
      >
        {children}
      </a>
    </Button>
  ) : (
    <Button
      type="button"
      variant="ghost"
      size="icon-xs"
      className="size-6"
      aria-label={label}
      onClick={(event) => {
        event.stopPropagation()
        onClick?.(event)
      }}
    >
      {children}
    </Button>
  )

  if (!tooltip) {
    return trigger
  }
  return (
    <Tooltip>
      <TooltipTrigger asChild>{trigger}</TooltipTrigger>
      <TooltipContent side="top" sideOffset={4}>
        {label}
      </TooltipContent>
    </Tooltip>
  )
}
