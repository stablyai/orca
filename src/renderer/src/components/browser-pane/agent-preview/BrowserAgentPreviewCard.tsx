import { Globe, Minus, Pin, PinOff, Plus, SquareArrowOutUpRight, X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import type { BrowserAgentPreviewFrame } from '#shared/browser/automation/browser-agent-preview-contract'

export type BrowserAgentPreviewCardProps = {
  title: string
  host: string
  worktreeName: string | null
  frame: BrowserAgentPreviewFrame | null
  busy: boolean
  front: boolean
  pinned: boolean
  collapsed: boolean
  /** "2/3" when more than one page is in the deck. */
  position: string | null
  viewportHeight: number
  onHeaderPointerDown: (event: React.PointerEvent<HTMLElement>) => void
  onBringToFront: () => void
  onCycle: () => void
  onOpen: () => void
  onTogglePinned: () => void
  onToggleCollapsed: () => void
  onClose: () => void
}

function HeaderAction({
  label,
  pressed,
  onClick,
  children
}: {
  label: string
  pressed?: boolean
  onClick: () => void
  children: React.ReactNode
}): React.JSX.Element {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          variant="strip-icon"
          size="strip-icon"
          aria-label={label}
          aria-pressed={pressed}
          onPointerDown={(event) => event.stopPropagation()}
          onClick={(event) => {
            event.stopPropagation()
            onClick()
          }}
        >
          {children}
        </Button>
      </TooltipTrigger>
      <TooltipContent side="top" sideOffset={4}>
        {label}
      </TooltipContent>
    </Tooltip>
  )
}

/** One page in the deck: Orca's popover card with a tab-strip header and the page's live still. */
export function BrowserAgentPreviewCard(props: BrowserAgentPreviewCardProps): React.JSX.Element {
  const t = useTranslate()
  const { front, busy, collapsed, frame } = props
  const showActions = front
  return (
    <div
      role="group"
      aria-label={t('browser.agentPreview.region', 'Agent browser preview')}
      data-slot="browser-agent-preview-card"
      data-busy={busy || undefined}
      data-front={front || undefined}
      className={cn(
        'relative flex w-full flex-col overflow-hidden rounded-xl border bg-popover text-popover-foreground shadow-floating transition-colors',
        busy ? 'border-agent-preview-accent/55' : 'border-border',
        !front && 'cursor-pointer'
      )}
      onClick={front ? undefined : props.onBringToFront}
    >
      <div
        className={cn(
          'relative flex h-8 shrink-0 select-none items-center gap-1.5 pr-1 pl-2.5',
          front ? 'cursor-grab active:cursor-grabbing' : 'cursor-pointer',
          !collapsed && 'border-b border-border'
        )}
        onPointerDown={front ? props.onHeaderPointerDown : undefined}
      >
        <span
          aria-hidden
          className={cn(
            'size-1.5 shrink-0 rounded-full',
            busy ? 'bg-agent-preview-accent motion-safe:animate-pulse' : 'bg-muted-foreground/45'
          )}
        />
        <span
          className={cn(
            'min-w-0 max-w-1/2 truncate text-xs font-medium',
            !front && 'text-muted-foreground'
          )}
        >
          {props.title}
        </span>
        {props.host ? (
          <>
            <span aria-hidden className="shrink-0 text-2xs text-muted-foreground/60">
              ·
            </span>
            <span className="min-w-0 flex-1 truncate text-2xs text-muted-foreground">
              {props.host}
            </span>
          </>
        ) : (
          <span className="flex-1" />
        )}
        {props.position && showActions ? (
          <Button
            variant="strip-pill"
            size="strip-pill"
            aria-label={t('browser.agentPreview.next', 'Show the next page')}
            onPointerDown={(event) => event.stopPropagation()}
            onClick={(event) => {
              event.stopPropagation()
              props.onCycle()
            }}
          >
            <span className="tabular-nums">{props.position}</span>
          </Button>
        ) : null}
        {showActions ? (
          <div className="flex shrink-0 items-center">
            <HeaderAction
              label={
                props.pinned
                  ? t('browser.agentPreview.unpin', 'Let previews close when idle')
                  : t('browser.agentPreview.pin', 'Keep previews open')
              }
              pressed={props.pinned}
              onClick={props.onTogglePinned}
            >
              {props.pinned ? <PinOff /> : <Pin />}
            </HeaderAction>
            <HeaderAction
              label={t('browser.agentPreview.open', 'Open this page')}
              onClick={props.onOpen}
            >
              <SquareArrowOutUpRight />
            </HeaderAction>
            <HeaderAction
              label={
                collapsed
                  ? t('browser.agentPreview.expand', 'Expand preview')
                  : t('browser.agentPreview.collapse', 'Collapse preview')
              }
              pressed={collapsed}
              onClick={props.onToggleCollapsed}
            >
              {collapsed ? <Plus /> : <Minus />}
            </HeaderAction>
            <HeaderAction
              label={t('browser.agentPreview.close', 'Close preview')}
              onClick={props.onClose}
            >
              <X />
            </HeaderAction>
          </div>
        ) : null}
        {busy ? (
          <span
            aria-hidden
            className="browser-agent-preview-shimmer absolute inset-x-0 bottom-0 h-px"
          />
        ) : null}
      </div>
      {collapsed ? null : (
        <div className="p-1.5">
          <div
            className="relative flex items-center justify-center overflow-hidden rounded-lg border border-border bg-background"
            style={{ height: props.viewportHeight }}
            onDoubleClick={front ? props.onOpen : undefined}
          >
            {frame ? (
              <img
                src={frame.dataUrl}
                alt=""
                draggable={false}
                className="size-full object-contain"
              />
            ) : (
              <div className="flex flex-col items-center gap-1.5 text-muted-foreground">
                <Globe className="size-4 opacity-75" />
                <span className="text-2xs">
                  {t('browser.agentPreview.waiting', 'Waiting for the first frame…')}
                </span>
              </div>
            )}
            {props.worktreeName ? (
              <span className="absolute bottom-1.5 left-1.5 max-w-1/2 truncate rounded-md border border-border bg-popover/90 px-1.5 py-0.5 font-mono text-3xs text-muted-foreground backdrop-blur-xs">
                {props.worktreeName}
              </span>
            ) : null}
            {!front ? <div aria-hidden className="absolute inset-0 bg-background/35" /> : null}
          </div>
        </div>
      )}
    </div>
  )
}
