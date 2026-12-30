import type React from 'react'
import { ArrowDown, Check, Clock, Loader2, RefreshCw, Server } from 'lucide-react'
import { Button } from '../../ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '../../ui/tooltip'
import { cn } from '@/lib/class-names'
import { getReleaseNotesUrlForVersion } from '../../../../../shared/updater/release-channel'
import type { UpdateStatus } from '../../../../../shared/updater/update-status-types'
import type { UpdateStatusLine } from './update-status-row-model'

export function releaseNotesUrl(status: UpdateStatus, version: string): string {
  const url = 'releaseUrl' in status ? status.releaseUrl : undefined
  return url ?? getReleaseNotesUrlForVersion(version)
}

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
  alert: 'bg-destructive text-destructive-foreground',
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
  const glyph =
    kind === 'arrow' ? (
      <ArrowDown className="size-2.5" strokeWidth={3} />
    ) : kind === 'clock' ? (
      <Clock className="size-2.5" strokeWidth={2.75} />
    ) : kind === 'check' ? (
      <Check className="size-2.5" strokeWidth={3} />
    ) : (
      <svg
        viewBox="0 0 12 12"
        className="size-2.5"
        fill="none"
        stroke="currentColor"
        strokeWidth="2.2"
        strokeLinecap="round"
      >
        <path d="M6 2.2v4.3" />
        <circle cx="6" cy="9.4" r="0.85" fill="currentColor" stroke="none" />
      </svg>
    )
  return (
    <span
      aria-hidden
      className={cn(
        'absolute -right-0.5 -bottom-0.5 grid size-[15px] place-items-center rounded-full border-2 border-card',
        BADGE_CLASS[kind]
      )}
    >
      {glyph}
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

export function VersionText({
  lead,
  suffix,
  loading = false,
  loadingLabel,
  placeholderClassName = 'h-3.5 w-28'
}: {
  lead: string
  suffix: string
  loading?: boolean
  loadingLabel?: string
  placeholderClassName?: string
}): React.JSX.Element {
  if (loading) {
    return (
      <span className="inline-flex items-center">
        <span aria-hidden className={cn('inline-block rounded bg-muted', placeholderClassName)} />
        {loadingLabel ? <span className="sr-only">{loadingLabel}</span> : null}
      </span>
    )
  }
  return (
    <span className="inline-flex min-w-0 max-w-full items-baseline">
      <span className="shrink-0">{lead}</span>
      {suffix ? <span className="min-w-0 truncate">{suffix}</span> : null}
    </span>
  )
}

export function ServerLoadingSkeletonRow({ label }: { label: string }): React.JSX.Element {
  return (
    <div data-settings-row="" role="status" aria-label={label}>
      <div className="grid grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-x-2.5 py-1">
        <span aria-hidden className="row-span-2 size-9 shrink-0 rounded-lg bg-muted" />
        <span aria-hidden className="h-3.5 w-40 rounded bg-muted" />
        <span aria-hidden className="row-span-2 h-7 w-20 rounded-md bg-muted" />
        <span aria-hidden className="mt-1.5 h-3 w-28 rounded bg-muted/70" />
      </div>
    </div>
  )
}

export function ResponsiveLabel({
  full,
  narrow,
  scope
}: {
  full: string
  narrow?: string
  scope: 'about-status' | 'about-row'
}): React.JSX.Element {
  if (!narrow || full === narrow) {
    return <>{full}</>
  }
  return scope === 'about-status' ? (
    <>
      <span className="@max-xs/about-status:hidden">{full}</span>
      <span className="hidden @max-xs/about-status:inline">{narrow}</span>
    </>
  ) : (
    <>
      <span className="@max-xs/about-row:hidden">{full}</span>
      <span className="hidden @max-xs/about-row:inline">{narrow}</span>
    </>
  )
}

export function getRowVersionMeta(
  line: UpdateStatusLine,
  semver: string
): { versionDetail: string | null; downloadPercent: number | null } {
  const target =
    'version' in line && line.kind !== 'downloading' && line.kind !== 'installing'
      ? line.version
      : null
  const downloadPercent =
    line.kind === 'downloading' ? Math.max(0, Math.min(100, Math.round(line.percent))) : null
  return { versionDetail: target ? `${semver} → ${target}` : null, downloadPercent }
}

export function ServerListSkeletonRows({ count }: { count: number }): React.JSX.Element {
  const rows = Math.max(1, Math.min(count, 4))
  return (
    <div aria-hidden className="divide-y divide-border">
      {Array.from({ length: rows }, (_, index) => (
        <div key={index} className="flex items-center justify-between gap-3 py-2.5">
          <div className="flex items-center gap-2.5">
            <span className="size-2 shrink-0 rounded-full bg-muted" />
            <div className="space-y-1.5">
              <span className="block h-3.5 w-28 rounded bg-muted" />
              <span className="block h-3 w-20 rounded bg-muted/70" />
            </div>
          </div>
          <span className="h-7 w-16 rounded-md bg-muted" />
        </div>
      ))}
    </div>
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
