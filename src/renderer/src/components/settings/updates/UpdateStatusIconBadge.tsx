import type React from 'react'
import { AlertCircle, ArrowDown, Check, Clock, Loader2, RefreshCw, Server } from 'lucide-react'
import { Button } from '../../ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '../../ui/tooltip'
import { cn } from '@/lib/class-names'
import type { UpdateStatusLine } from './update-status-row-model'

export type ServerStatusTone =
  | 'default'
  | 'accent'
  | 'warning'
  | 'destructive'
  | 'success'
  | 'muted'
type BadgeKind = 'arrow' | 'clock' | 'alert' | 'check' | 'muted-alert'

const BADGE_CLASS: Record<BadgeKind, string> = {
  arrow: 'bg-theme-accent-fill text-theme-accent-foreground',
  clock: 'bg-status-warning text-black',
  alert: 'bg-destructive text-white',
  check: 'bg-status-success text-background',
  'muted-alert': 'bg-muted-foreground text-card'
}
const TILE_CLASS: Record<ServerStatusTone, string> = {
  accent: 'border-theme-accent/30 bg-theme-accent/12 text-theme-accent',
  warning: 'border-status-warning-border bg-status-warning-background text-status-warning-text',
  destructive: 'border-destructive/35 bg-destructive/10 text-destructive',
  success: 'border-status-success-border bg-status-success-background text-status-success',
  muted: 'border-border bg-secondary text-foreground',
  default: 'border-border bg-secondary text-foreground'
}
const APP_ARROW_KINDS = new Set<UpdateStatusLine['kind']>([
  'available',
  'held-ready',
  'ready',
  'install-on-quit',
  'downloading',
  'installing'
])
const SERVER_BADGE: Partial<Record<ServerStatusTone, BadgeKind>> = {
  destructive: 'alert',
  warning: 'clock',
  success: 'check',
  muted: 'muted-alert'
}

function CornerBadge({ kind }: { kind: BadgeKind }): React.JSX.Element {
  const Icon =
    kind === 'arrow' ? ArrowDown : kind === 'clock' ? Clock : kind === 'check' ? Check : AlertCircle
  return (
    <span
      aria-hidden
      className={cn(
        'absolute -right-0.5 -bottom-0.5 grid size-[15px] place-items-center rounded-full border-2 border-card',
        BADGE_CLASS[kind]
      )}
    >
      <Icon className="size-2.5" strokeWidth={kind === 'arrow' || kind === 'check' ? 3 : 2.75} />
    </span>
  )
}

export function AppStatusBadge({ line }: { line: UpdateStatusLine }): React.JSX.Element | null {
  const kind: BadgeKind | null = APP_ARROW_KINDS.has(line.kind)
    ? 'arrow'
    : line.kind === 'held'
      ? 'clock'
      : line.kind === 'failed' || line.kind === 'install-blocked'
        ? 'alert'
        : null
  return kind ? <CornerBadge kind={kind} /> : null
}

export function ServerStatusIcon({
  tone,
  showArrow,
  checking
}: {
  tone: ServerStatusTone
  showArrow: boolean
  checking: boolean
}): React.JSX.Element {
  const badge = tone === 'accent' ? (showArrow ? 'arrow' : undefined) : SERVER_BADGE[tone]
  return (
    <div
      aria-hidden
      className={cn('relative grid size-9 place-items-center rounded-lg border', TILE_CLASS[tone])}
    >
      {checking ? <Loader2 className="size-4 animate-spin" /> : <Server className="size-4" />}
      {badge ? <CornerBadge kind={badge} /> : null}
    </div>
  )
}

export function AppDownloadProgressBar({
  percent,
  label
}: {
  percent: number | null
  label?: string
}): React.JSX.Element | null {
  if (percent === null) {
    return null
  }
  return (
    <div
      role="progressbar"
      aria-label={label}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={percent}
      className="absolute start-[2.875rem] end-0 bottom-0 h-0.5 overflow-hidden rounded-full bg-border @max-xs/about-status:start-0"
    >
      <div className="h-full bg-theme-accent" style={{ width: `${percent}%` }} />
    </div>
  )
}

/** Dev builds carry a long build suffix; the semver must stay whole, so only the suffix truncates. */
export function splitVersion(version: string | null): { semver: string; suffix: string } {
  if (!version) {
    return { semver: '…', suffix: '' }
  }
  const dash = version.indexOf('-')
  return dash === -1
    ? { semver: version, suffix: '' }
    : { semver: version.slice(0, dash), suffix: version.slice(dash) }
}

export function VersionText({ lead, suffix }: { lead: string; suffix: string }): React.JSX.Element {
  return (
    <span className="inline-flex min-w-0 max-w-full items-baseline">
      <span className="shrink-0">{lead}</span>
      {suffix ? <span className="min-w-0 truncate">{suffix}</span> : null}
    </span>
  )
}

export function SecondaryCheckIconButton({
  label,
  hint,
  disabled,
  onClick
}: {
  label: string
  hint: string
  disabled?: boolean
  onClick: (event: React.MouseEvent<HTMLButtonElement>) => void
}): React.JSX.Element {
  return (
    <span className="@max-xs/about-status:hidden">
      <Tooltip>
        <TooltipTrigger asChild>
          <Button
            type="button"
            variant="ghost-muted"
            size="icon-sm"
            className="size-7"
            aria-label={label}
            disabled={disabled}
            onClick={onClick}
          >
            <RefreshCw />
          </Button>
        </TooltipTrigger>
        <TooltipContent side="top" sideOffset={4} className="max-w-xs">
          {label}
          <span className="block text-muted-foreground">{hint}</span>
        </TooltipContent>
      </Tooltip>
    </span>
  )
}
