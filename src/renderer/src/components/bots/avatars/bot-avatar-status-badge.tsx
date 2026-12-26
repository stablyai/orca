// A bot picture's corner badge, drawn the same in both card styles: worktree cards size theirs per style.
import type React from 'react'
import { Moon, Unplug } from 'lucide-react'
import { AgentWorkingSpinner } from '@/components/agent/status/AgentWorkingSpinner'
import { GaugeMaxIcon } from '@/components/icons/GaugeMaxIcon'
import { STATE_INDICATOR_TOOLTIP_DELAY_MS } from '@/components/agent/status/StateIndicatorTooltip'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import StatusIndicator from '@/components/sidebar/workspace-card/surface/StatusIndicator'
import { selectIsSleepingWorktree } from '@/lib/workspace/sleep/use-worktree-sleep-state'
import { useTranslate } from '@/i18n/use-translate'
import { getWorktreeStatusLabel } from '@/lib/workspace/activity/worktree-status'
import {
  isWorkspaceOwnedByThisWindow,
  useWindowOwnershipSnapshot
} from '@/lib/workspace/ownership/window-ownership-client'
import { useAppStore } from '@/store'
import type { ExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import type { WorktreeStatus } from '../../../../../shared/worktree/row-display/worktree-status-rollup'
import { joinSentences, sentenceStop } from '../../../../../shared/text/sentence-joining'
import type { UsageLimitStopBadgeTip } from '../core/BotUsageLimitMark'

// Drawn as 12px icons; every other status is an 8px dot.
const ICON_STATUSES = new Set<WorktreeStatus | null>([
  'monitoring',
  'permission',
  'unconfirmed',
  'working'
])
// The quiet statuses a sleeping home shows as a moon.
const QUIET_STATUSES = new Set<WorktreeStatus | null>(['active', 'done', 'inactive'])
// A real stop (. ! ? 。 …) or a colon, possibly inside closing quotes or brackets, spaced as French
// « … » is; a bare ")" is not one.
const ALREADY_STOPPED = /[\p{Sentence_Terminal}\u2026:\uFF1A][\s\p{Pe}\p{Pf}"']*$/u
const TRAILING_MARKS = /[\p{P}\p{S}]+$/u

export type BotAvatarBadgeState = {
  status: WorktreeStatus | null
  sleeping: boolean
  /** Stopped on a usage limit while quiet: a solid amber gauge badge, with this as its tooltip. */
  stopTip?: UsageLimitStopBadgeTip | null
  /** Its host is disconnected: the corner says so when the row's line doesn't. */
  offline?: boolean
}

// Why: screen readers get the tip's two lines as two sentences, stopped in the title's language
// (。 after CJK text, "." otherwise), so a pack title like "Usage limit (5h)" still ends before the time.
function usageLimitStopLabel({ title: rawTitle, detail }: UsageLimitStopBadgeTip): string {
  const title = rawTitle.trim()
  const stop =
    title === '' || ALREADY_STOPPED.test(title)
      ? ''
      : sentenceStop(title.replace(TRAILING_MARKS, ''))
  return joinSentences([`${title}${stop}`, detail])
}

/** Whether the home sleeps while its status is quiet, so its badge is the moon. */
export function useBotAvatarBadgeSleeping(
  workspaceId: string,
  status: WorktreeStatus | null,
  hostId?: ExecutionHostId | null,
  windowMarkerKey?: string | null
): boolean {
  const ownershipSnapshot = useWindowOwnershipSnapshot()
  const ownedElsewhere =
    Boolean(windowMarkerKey) ||
    (hostId !== undefined && !isWorkspaceOwnedByThisWindow(workspaceId, hostId, ownershipSnapshot))
  return useAppStore(
    (s) => !ownedElsewhere && QUIET_STATUSES.has(status) && selectIsSleepingWorktree(s, workspaceId)
  )
}

function hasAvatarStatusBadge({
  status,
  sleeping,
  stopTip,
  offline
}: BotAvatarBadgeState): boolean {
  return (
    Boolean(stopTip) ||
    offline === true ||
    (status !== null && (sleeping || (status !== 'active' && status !== 'done')))
  )
}

/** A 2px gap around the badge, cut from the picture so the row's own background (hover and
 *  selection included) shows through instead of a painted disc. */
export function botAvatarBadgeCutout({
  status,
  sleeping,
  stopTip = null,
  offline = false
}: BotAvatarBadgeState): React.CSSProperties | undefined {
  if (!hasAvatarStatusBadge({ status, sleeping, stopTip, offline })) {
    return undefined
  }
  // The usage-limit badge is a 16px disc; status icons are 12px and dots 8px.
  const radius = stopTip
    ? 10
    : offline || ICON_STATUSES.has(status) || (sleeping && QUIET_STATUSES.has(status))
      ? 8
      : 6
  return {
    maskImage: `radial-gradient(circle at calc(100% - 3px) calc(100% - 3px), transparent ${radius}px, #000 ${radius + 0.5}px)`,
    // A stopped bot's picture fades so the amber badge carries the row.
    ...(stopTip ? { opacity: 0.4 } : {})
  }
}

/** The badge, centred 3px in from the picture's bottom-right corner; pair it with the cutout. */
export function BotAvatarStatusBadge({
  status,
  sleeping,
  stopTip = null,
  offline = false,
  labelId
}: BotAvatarBadgeState & {
  /** Set on the status's words, for a control that names them. */
  labelId?: string
}): React.JSX.Element | null {
  const t = useTranslate()
  const anchor = 'absolute right-[3px] bottom-[3px] flex size-0 items-center justify-center'
  if (offline) {
    const label = t('bots.row.disconnected', 'Disconnected')
    return (
      <span data-worktree-card-status-slot="" className={anchor}>
        <span className="flex size-3 shrink-0 items-center justify-center" aria-hidden>
          <Unplug className="size-3 text-muted-foreground" />
        </span>
        <span className="sr-only">{label}</span>
      </span>
    )
  }
  if (stopTip) {
    const label = usageLimitStopLabel(stopTip)
    return (
      <span data-worktree-card-status-slot="" className={anchor}>
        <Tooltip delayDuration={STATE_INDICATOR_TOOLTIP_DELAY_MS}>
          <TooltipTrigger asChild>
            {/* Focusable so keyboard users reach the tip; the row's Enter still opens the bot. */}
            <span
              role="img"
              tabIndex={0}
              aria-label={label}
              className="flex size-4 shrink-0 items-center justify-center rounded-full bg-status-warning text-black outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              <GaugeMaxIcon className="size-[11px]" strokeWidth={2.5} />
            </span>
          </TooltipTrigger>
          <TooltipContent side="top" sideOffset={6} collisionPadding={8} className="max-w-[210px]">
            <div className="font-semibold">{stopTip.title}</div>
            <div className="text-background/70">{stopTip.detail}</div>
          </TooltipContent>
        </Tooltip>
      </span>
    )
  }
  if (status === null || !hasAvatarStatusBadge({ status, sleeping })) {
    return null
  }
  const label =
    status === 'inactive'
      ? t('bots.row.paused', 'Paused')
      : getWorktreeStatusLabel(status) || status
  const glyph =
    sleeping && QUIET_STATUSES.has(status) ? (
      <Moon className="size-3 text-muted-foreground" />
    ) : status === 'working' ? (
      <AgentWorkingSpinner size={10} />
    ) : (
      <StatusIndicator status={status} showTooltip={false} />
    )
  return (
    <span data-worktree-card-status-slot="" className={anchor}>
      <span className="flex size-3 shrink-0 items-center justify-center" aria-hidden>
        {glyph}
      </span>
      <span id={labelId} className="sr-only">
        {label}
      </span>
    </span>
  )
}
